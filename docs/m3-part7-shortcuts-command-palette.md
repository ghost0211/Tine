# M3 Part 7：自定义快捷键体系与命令面板

本文档记录 Tine **M3 Part 7（自定义快捷键体系与命令面板）** 的整体架构、命令清单、快捷键解析与冲突判定规则、设置中心与命令面板实现、`settings.json` 并发持久化方案、Git 写操作与模态保护机制、自动化测试结果、Linux 真实 Tauri 桌面验证与性能观察。

---

## 1. 阶段范围与非目标

### 本阶段交付范围

1. **统一类型安全命令注册与执行体系**（`src/commands/`）：59 个稳定、与显示语言无关的应用与 Git 工作流命令，静态元数据与运行时处理器解耦，严格遵循活动仓库隔离与 React StrictMode 生命周期。
2. **跨平台快捷键模型、解析、匹配与动态展示**（`src/lib/shortcutModel.ts` / `shortcutParser.ts` / `shortcutMatcher.ts`）：支持 `Mod` / `Ctrl` / `Alt` / `Shift` / `Meta`、字母/数字/小键盘区分、F1–F12、导航键与标点，正确处理 Linux WebKit `ISO_Left_Tab`、CJK 全角标点回退、`AltGraph`、IME 组合态与 `event.repeat`。
3. **8 层优先级上下文保护与统一分发器**（`commandContext.ts` / `commandDispatcher.ts`）：单一应用级捕获阶段监听入口，确保模态弹窗、快捷键录制器、命令面板、输入框、CodeMirror 与原生按钮/复选框不被越权穿透，彻底杜绝 M3 Part 6 曾出现的 Settings 弹窗下 `Ctrl+S` 穿透写入冲突工作树的回归。
4. **Keyboard Shortcuts 设置界面**（`src/features/settings/KeyboardShortcutsPanel.tsx`）：接入 M3 Part 6 全局设置中心，支持多维搜索、过滤（全部 / 已自定义 / 未绑定 / 存在冲突）、模态化快捷键录制、上下文感知冲突检测、原子替换解绑及单项/全部重置（带确认）。
5. **可搜索 Command Palette 命令面板**（`src/features/commands/CommandPalette.tsx`）：支持多级排序搜索、绑定快捷键反查、最近成功命令提升、不可用原因展示、打开前上下文快照与执行前过期校验、IME 保护与安全焦点恢复。
6. **高频 Git 键盘工作流、动态提示与 `settings.json` 并发协调持久化**：补齐 Local Changes 文件列表、Commit Graph、Diff 行级选区与 Conflict Editor 键盘交互，全仓迁移硬编码快捷键提示为实时动态绑定，并在 Rust 与前端建立外观与快捷键分区协同保存队列。

### 明确非目标（留待后续阶段）

- 全应用国际化与语言包迁移（本阶段已采用语言无关的稳定命令 ID 并预留文案扩展点）
- 操作系统级后台全局热键（所有快捷键仅作用于 Tine 应用窗口内部）
- 多段组合键（如 `Ctrl+K Ctrl+S`）、Vim / Emacs 模拟模式、用户宏或脚本执行
- 通过配置拼接任意 Shell 命令、可执行文件路径、动态 JS 或原始 Git CLI 参数
- Git 可执行文件路径配置、Git 用户身份管理、日志诊断重构、自动更新与多平台正式签名发布
- 重写现有 Git 引擎或修改 M3 Part 2–5 代理 / Submodule / Worktree / LFS 后端实现

---

## 2. 命令注册及执行架构

```text
src/
├── commands/
│   ├── commandTypes.ts          # 强类型 CommandId / Category / Context / Snapshot / Handler 契约
│   ├── commandDefinitions.ts    # 59 个静态命令定义与分类元数据（与显示语言和运行时逻辑解耦）
│   ├── commandContext.ts        # 16 类上下文特异性、互斥矩阵、冲突检测、输入/模态探测、运行时 Surface
│   ├── commandRegistry.ts       # StrictMode 安全注册栈、活动仓库过滤、快照采集与过期校验执行器
│   └── commandDispatcher.ts     # 单一引用计数 window keydown (capture) 8 层优先级分发引擎
├── lib/
│   ├── shortcutModel.ts         # 规范化结构、平台修饰键映射、指纹计算与跨平台格式化
│   ├── shortcutParser.ts        # 字符串/DOM 事件解析、物理 code 回退、IME & AltGraph 识别
│   └── shortcutMatcher.ts       # 单组合键精确匹配与 repeat/defaultPrevented 保护
└── features/
    ├── commands/
    │   ├── commandPaletteModel.ts # 6 级排序打分、导航与焦点恢复策略（纯函数）
    │   └── CommandPalette.tsx     # 命令面板浮层 UI
    └── settings/
        ├── keyboardShortcutsModel.ts # 快捷键表格筛选、搜索与冲突聚合（纯函数）
        └── KeyboardShortcutsPanel.tsx # 快捷键列表、录制器浮层与冲突确认弹窗
```

### 注册生命周期与执行一致性

- **零重复业务实现**：所有命令通过 `useCommandHandlers(repoId, handlers, enabled)` 绑定到现有组件的真实回调（如 `ChangesPanel.handleStageEntry`/`handleCommit`、`usePatchControls.applySelected`、`ConflictEditor.requestSave`/`requestSaveResolve`、`SyncControls` 对话框、`Sidebar` 的 `RefDialog`、`LfsSection` 的 `LfsManagerDialog`），不复制独立 Git 写操作，也不采用 DOM 模拟点击按钮。
- **React StrictMode 安全**：每次 `registerCommandHandler` 分配递增 `token`，卸载清理仅移除自身 `token`，双挂载不残留重复处理器。
- **挂起仓库彻底隔离**：`getActiveCommandHandler(commandId, activeRepoId)` 严格过滤 `handler.repoId !== null && handler.repoId !== activeRepoId`；`SyncControls` 仅在 `active === true` 时注册；切换或关闭仓库时同步清理 `RepoRuntimeSurface`（`conflictPath` / `diffPatchId` 等）。
- **无副作用注册**：处理器表存于 `useRef` 与模块级 `Map`，注册与查询不触发任何 Git IPC、Query 失效或全局 Zustand 重渲染。

---

## 3. 完整命令清单（共 59 个）

> 共注册 **59** 个命令：其中 **49** 个展示在 Command Palette 中，`app.openCommandPalette` 与 `repository.activateTab1..9` 仅在 Keyboard Shortcuts 中配置与触发，避免淹没命令面板列表。

### Application（10）

| Command ID | 显示名称 | 默认快捷键 | 适用上下文 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `app.openCommandPalette` | Command Palette | `Mod+Shift+P` | Global | 始终可用（面板内隐藏） |
| `app.openSettings` | Open Settings | `Mod+Comma` | Global | 始终可用 |
| `app.openKeyboardShortcuts` | Open Keyboard Shortcuts | — | Global | 始终可用 |
| `repository.open` | Open Repository… | `Mod+O` | Global | 桌面运行时可用 |
| `app.manageRepositories` | Manage Repositories… | — | Global | 始终可用 |
| `repository.quickSwitch` | Quick Switch Repository | `Mod+K` | Global | 始终可用 |
| `view.commandLog` | Toggle Command Log | — | Global | 始终可用 |
| `app.themeLight` | Switch to Light Theme | — | Global | 设置可写（非未来版本只读） |
| `app.themeDark` | Switch to Dark Theme | — | Global | 设置可写（非未来版本只读） |
| `app.themeSystem` | Follow System Theme | — | Global | 设置可写（非未来版本只读） |

### Repository（16）

| Command ID | 显示名称 | 默认快捷键 | 适用上下文 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `repository.refresh` | Refresh Repository | `F5` | Repository | 存在活动仓库 |
| `repository.close` | Close Current Repository | `Mod+W` | Repository | 存在活动仓库（受未保存冲突保护） |
| `repository.nextTab` | Next Repository Tab | `Ctrl+Tab` | Repository Tabs | 打开仓库数 `>= 2` |
| `repository.previousTab` | Previous Repository Tab | `Ctrl+Shift+Tab` | Repository Tabs | 打开仓库数 `>= 2` |
| `repository.activateTab1..9` | Activate Repository Tab 1..9 | `Mod+1`..`Mod+9` | Repository Tabs | 对应序号标签已打开（面板内隐藏） |
| `view.localChanges` | Show Local Changes | — | Repository | 存在活动仓库（受未保存冲突保护） |
| `view.commitHistory` | Show Commit History | — | Repository | 存在活动仓库（受未保存冲突保护） |
| `repository.openNetworkSettings` | Open Repository Network Settings | — | Repository | 存在活动仓库 |

### Commit Graph（7）

| Command ID | 显示名称 | 默认快捷键 | 适用上下文 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `graph.focusSearch` | Focus Commit Search | `Mod+F` | Commit History | 活动视图为 Commit History |
| `graph.clearSearch` | Clear Commit Search | — | Commit History | 当前搜索词非空 |
| `graph.copyCommitOid` | Copy Selected Commit SHA | — | Commit History | 已选中提交 |
| `graph.openCommitDetails` | Open Selected Commit Details | — | Commit History | 已选中提交 |
| `graph.cherryPickSelected` | Cherry-pick Selected Commit… | — | Commit History | 已选中提交且无进行中仓库操作（进入预览确认弹窗） |
| `graph.revertSelected` | Revert Selected Commit… | — | Commit History | 已选中提交且无进行中仓库操作（进入预览确认弹窗） |
| `graph.startInteractiveRebase` | Start Interactive Rebase… | — | Commit History | 已选中基准提交且无进行中操作（进入 Rebase 计划编辑器） |

### Local Changes（8）

| Command ID | 显示名称 | 默认快捷键 | 适用上下文 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `changes.focusCommitMessage` | Focus Commit Message | — | Local Changes | 非 Bare 仓库的 Local Changes 视图 |
| `changes.stageSelected` | Stage Selected File | `Space` | Unstaged Files | 选中 Unstaged / Untracked 文件且空闲（跳过冲突区） |
| `changes.unstageSelected` | Unstage Selected File | `Space` | Staged Files | 选中 Staged 文件且空闲 |
| `changes.stageAll` | Stage All Changes | — | Local Changes | 存在未暂存改动且空闲（自动跳过未解决冲突） |
| `changes.unstageAll` | Unstage All Changes | — | Local Changes | 存在已暂存改动且空闲（自动跳过未解决冲突） |
| `changes.commit` | Commit Staged Changes | `Mod+Enter` | Local Changes · Commit Message | 非空消息、有暂存内容或 Amend、无冲突且未提交中 |
| `history.openFileHistory` | Open Selected File History | — | Local Changes · Commit History | 选中有效已追踪文件（遵循原有访问权限检查） |
| `history.openBlame` | Open Selected File Blame | — | Local Changes · Commit History | 选中有效可 Blame 文本文件（遵循原有访问权限检查） |

### Diff（5）

| Command ID | 显示名称 | 默认快捷键 | 适用上下文 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `diff.viewUnified` | Switch to Unified Diff | — | Diff Viewer | Diff 视图已挂载 |
| `diff.viewSplit` | Switch to Side-by-Side Diff | — | Diff Viewer | Diff 视图已挂载 |
| `diff.toggleViewMode` | Toggle Diff Mode | — | Diff Viewer | Diff 视图已挂载 |
| `diff.stageSelectedLines` | Stage Selected Lines | — | Diff Line Selection | 非历史只读/非 LFS/非二进制、未暂存 Diff、有效 `patchId` 且选区行数 `> 0` |
| `diff.unstageSelectedLines` | Unstage Selected Lines | — | Diff Line Selection | 非历史只读/非 LFS/非二进制、已暂存 Diff、有效 `patchId` 且选区行数 `> 0` |

### Conflict（5）

| Command ID | 显示名称 | 默认快捷键 | 适用上下文 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `conflict.next` | Next Unresolved Conflict | `F7` | Conflict Editor | 文本三方合并编辑器就绪、存在冲突块、无弹窗且非忙 |
| `conflict.previous` | Previous Unresolved Conflict | `Shift+F7` | Conflict Editor | 同上 |
| `conflict.find` | Find in Conflict Result | `Mod+F` | Conflict Editor | CodeMirror 结果编辑器就绪、无弹窗且非忙 |
| `conflict.save` | Save Conflict Result | `Mod+S` | Conflict Editor | 结果编辑器就绪、无弹窗且非忙（保留快照校验） |
| `conflict.saveAndResolve` | Save and Mark Resolved | `Mod+Shift+S` | Conflict Editor | 结果编辑器就绪、无弹窗且非忙（保留未解决块二次确认） |

### Repository Management（8）

| Command ID | 显示名称 | 默认快捷键 | 适用上下文 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `repo.openWorktrees` | Open Worktree Management | — | Repository | 活动仓库打开（展开并定位侧边栏 Worktrees 分区） |
| `repo.openSubmodules` | Open Submodule Management | — | Repository | 非 Bare 活动仓库（展开并定位侧边栏 Submodules 分区） |
| `repo.openLfsManagement` | Open Git LFS Management | — | Repository | 活动仓库打开（打开 `LfsManagerDialog`） |
| `repo.createBranch` | Create Branch… | — | Repository | 存在 HEAD 或选中提交（打开 `RefDialog`） |
| `repo.saveStash` | Save Stash… | — | Repository | 非 Bare 且存在初始提交（打开 `StashGroup` 保存弹窗） |
| `repo.openFetchDialog` | Fetch from Remote… | — | Repository | 至少配置一个 Remote 且未在同步中 |
| `repo.openPullDialog` | Pull from Remote… | — | Repository | 已检出非 Bare 本地分支、有 Remote 且未在同步中 |
| `repo.openPushDialog` | Push to Remote… | — | Repository | 已检出非 Bare 本地分支、有 Remote 且未在同步中 |

---

## 4. 默认快捷键对照表

| 功能 | 规范存储格式 | Windows / Linux | macOS | 上下文 |
| --- | --- | --- | --- | --- |
| 命令面板 | `Mod+Shift+P` | `Ctrl+Shift+P` | `⇧⌘P` | Global |
| 快速切换仓库 | `Mod+K` | `Ctrl+K` | `⌘K` | Global |
| 打开仓库 | `Mod+O` | `Ctrl+O` | `⌘O` | Global |
| 打开设置 | `Mod+Comma` | `Ctrl+,` | `⌘,` | Global |
| 关闭当前仓库标签 | `Mod+W` | `Ctrl+W` | `⌘W` | Repository |
| 下一仓库标签 | `Ctrl+Tab` | `Ctrl+Tab` | `⌃⇥` | Repository Tabs |
| 上一仓库标签 | `Ctrl+Shift+Tab` | `Ctrl+Shift+Tab` | `⌃⇧⇥` | Repository Tabs |
| 激活第 1–9 个仓库标签 | `Mod+1`..`Mod+9` | `Ctrl+1`..`Ctrl+9` | `⌘1`..`⌘9` | Repository Tabs |
| 刷新当前仓库 | `F5` | `F5` | `F5` | Repository |
| 暂存当前未暂存/未跟踪文件 | `Space` | `Space` | `Space` | Unstaged Files |
| 取消暂存当前已暂存文件 | `Space` | `Space` | `Space` | Staged Files |
| 提交已暂存内容 | `Mod+Enter` | `Ctrl+Enter` | `⌘↵` | Local Changes · Commit Message |
| 聚焦提交图搜索 | `Mod+F` | `Ctrl+F` | `⌘F` | Commit History |
| 下一个未解决冲突 | `F7` | `F7` | `F7` | Conflict Editor |
| 上一个未解决冲突 | `Shift+F7` | `Shift+F7` | `⇧F7` | Conflict Editor |
| 搜索冲突编辑器 | `Mod+F` | `Ctrl+F` | `⌘F` | Conflict Editor |
| 保存冲突结果 | `Mod+S` | `Ctrl+S` | `⌘S` | Conflict Editor |
| 保存并标记解决 | `Mod+Shift+S` | `Ctrl+Shift+S` | `⇧⌘S` | Conflict Editor |

---

## 5. Windows / Linux / macOS 差异

- **主修饰键（`Mod`）映射**：Windows / Linux 映射为 `Ctrl`（`ctrlKey`），macOS 映射为 `⌘`（`metaKey`）。
- **跨平台物理 `Ctrl`**：`Ctrl+Tab` 与 `Ctrl+Shift+Tab` 显式持久化为 `Ctrl+Tab` / `Ctrl+Shift+Tab`，在 macOS 下仍使用 Control（`⌃⇥` / `⌃⇧⇥`），不与系统 `⌘⇥` 冲突。
- **平台展示规范**：Windows / Linux 使用 `Ctrl+Shift+P`、`Ctrl+,`、`Ctrl+Enter`、`Alt+Left`；macOS 遵循 Apple HIG 顺序使用 `⌃⌥⇧⌘` 符号与 `↵`、`⇥`、`⌫`、`⌦`、`←/→/↑/↓`。
- **平台保留键拦截**：Windows / Linux 禁止绑定 `Alt+F4`；macOS 禁止绑定 `⌘Q`、`⌘H`、`⌘M`。
- **Linux WebKitGTK 特殊兼容**：`Ctrl+Shift+Tab` 在 WebKitGTK 下常发出 `event.key === "ISO_Left_Tab"` 或 `Unidentified`（附 `code: "Tab"`），解析器已显式归一为 `Tab`。

---

## 6. 快捷键解析、归一化与展示规则

- **混合字符语义 + 物理按键回退策略**（在录制、匹配、展示、持久化四端保持完全一致）：
  1. **小键盘与顶排数字显式区分**：`event.code` 以 `Numpad` 开头时归一为 `Numpad0`–`Numpad9`、`NumpadAdd` 等，不与顶排 `Digit0`–`Digit9` 混同。
  2. **功能键与控制/导航键**：语义识别 `F1`–`F12`、`Space`、`Enter`、`Escape`、`Tab`（含 `ISO_Left_Tab`）、`Backspace`、`Delete`、方向键、`Home`/`End`/`PageUp`/`PageDown`，缺失时回退 `event.code`。
  3. **拉丁字母 `A`–`Z`**：优先采用字符语义 `event.key`（尊重 Dvorak / AZERTY 等布局），若因 `Alt`/非拉丁输入法返回符号或非 ASCII 字符，则通过 `event.code`（`KeyA`–`KeyZ`）兜底。
  4. **顶排数字与标点**：优先采用 `event.code`（`Digit0`–`Digit9`、`Comma`、`Period` 等），既规避 `Shift+1 -> !` 歧义，也保证中文输入法全角 `，` 正确匹配 `Comma`。
- **规范化序列化**：修饰键固定顺序 `Mod -> Ctrl -> Alt -> Shift -> Meta -> <Key>`，自动去重与大小写归一；支持解析 `Primary+,`、`Alt+Left`、`Cmd+K` 等别名并写回规范格式。
- **输入法与修饰键保护**：`isComposing`、`nativeEvent.isComposing`、`keyCode === 229`、`Process`/`Dead`、`AltGraph`（含 `getModifierState("AltGraph")`）、纯修饰键按下、`defaultPrevented` 及默认 `event.repeat` 均直接忽略。

---

## 7. 上下文模型与优先级

系统识别 16 类上下文（`global`、`welcome`、`repository`、`repoTabs`、`commitGraph`、`graphSearch`、`localChanges`、`changesFileList`、`stagedList`、`unstagedList`、`commitMessage`、`diff`、`diffLineSelection`、`fileHistory`、`blame`、`conflictEditor`），事件分发严格遵守 **8 层优先级**：

1. **IME / AltGraph / 已阻止事件**：直接放行，永不拦截。
2. **快捷键录制器（`acquireShortcutRecorderLock`）**：拦截所有组合键（`Ctrl+W`/`Ctrl+O`/`F5`/`Ctrl+S` 等），绝不触发后台命令或浏览器行为；`Escape` 仅取消录制。
3. **顶层模态弹窗与确认框**（Settings、`ConflictDialog`、`ActionDialog`、`RefDialog`、`CommitOperationDialog`、`RebasePlanDialog`、`RebaseMessageDialog`、`LfsManagerDialog` 等）：阻止全部后台命令，并拦截 `F5`/`F7`/`Mod+S`/`Mod+Shift+S`/`Mod+R`/`Mod+F`/`Mod+P` 防止穿透至 WebView 或后台编辑器。
4. **Command Palette、Quick Switcher 与右键菜单**：阻止全部后台命令。
5. **文本输入控件与 CodeMirror**：保护 `<input>`、`<textarea>`、`<select>`、`contentEditable`、`role="textbox"` 与 `.cm-editor`，仅对显式声明 `allowInEditable`（如 `commitMessage` 的 `Mod+Enter`、`conflictEditor` 的冲突命令）且携带修饰键或功能键的命令放行，且永不劫持 `Mod+C/X/V/A/Z` 与单字符输入。
6. **原生交互控件保护**：焦点位于 `<button>`、链接、复选框或单选框时，裸 `Space`/`Enter` 交由浏览器原生激活，绝不误暂存文件。
7. **最具体活动上下文优先**：按特异性排序（`conflictEditor: 60` > `commitMessage/graphSearch: 55` > `diffLineSelection: 50` > `stagedList/unstagedList: 45` > `changesFileList/diff/blame: 40` > `commitGraph/localChanges/fileHistory: 30` > `repository/repoTabs: 20` > `welcome: 15` > `global: 10`）。
8. **高优先级阻断禁止回退**：若高特异性活动上下文匹配了当前按键但处于忙态或条件未满足，直接阻止，不执行低优先级的同键命令。若最高优先级仍有多个匹配项，暂停分发该组合键，用户可在设置中消除冲突。

---

## 8. 快捷键冲突判定规则

- **平台等价指纹**：基于 `shortcutPlatformFingerprint(parsed, mac)` 判断等价性——修饰键顺序不同、大小写不同、别名不同以及 `Mod` 与当前平台键（Windows/Linux 下 `Mod+K === Ctrl+K`，macOS 下 `Mod+K === Meta+K` 且与 `Ctrl+K` 区分）均能准确识别。
- **上下文互斥矩阵（`contextsCanOverlap`）**：
  - 互斥页面允许安全复用同键：如 `commitGraph` 与 `conflictEditor` 均使用 `Mod+F`；`unstagedList` 与 `stagedList` 均使用 `Space`；`welcome` 与仓库级命令互斥。
  - 重叠作用域（如 `global` 与任何子上下文、`repository` 与 `commitGraph`/`localChanges`/`conflictEditor`）同键即判定为冲突。
- **全生命周期检测**：录制候选键、跨平台加载配置（如 macOS 下分别绑定 `Ctrl+K` 与 `Mod+K` 后在 Linux 打开）、单击“恢复默认值”产生的新冲突均会实时检测并提示。
- **原子替换**：用户确认“Replace & Unbind”或“Restore & Unbind Conflicting”时，目标命令的新绑定与所有冲突命令的解绑在**同一次**状态更新与 IPC 写入中原子完成。

---

## 9. Keyboard Shortcuts 设置界面

- 在既有 `SettingsDialog` 中启用 `shortcuts` 分类（保留 `Appearance` 与 `Code & Diff`），左侧分类栏扩展至 `sm:w-60`、弹窗最大宽度 `960px`，确保大字号（18px）下分类名称与列表项清晰无裁切。
- 顶部提供搜索框（匹配命令名、ID、描述、分类、关键词、上下文、规范键与平台展示键）与 4 项过滤器（`All`、`Customized`、`Unbound`、`Conflicts` 及实时计数）。
- 表格固定列宽对齐展示 `Command`、`Shortcut`、`Context`（窄视口自动折叠，保留在 Tooltip 与录制器内）与 `Actions`（`Edit`、`Clear`、`Reset`），支持列表方向键 / `Home` / `End` / `Enter` 键盘操作。
- **独立浮层录制器**：打开时不引起底层列表高度跳动；实时显示按下的修饰键、拒绝仅修饰键或系统保留键、窗口 `blur` 时自动清理残留修饰键、结束后精准恢复焦点至原行 `Edit` 按钮。
- 底部操作栏提供带内联二次确认的 **Reset All Shortcuts**，仅重置已知命令并完整保留外观设置、未知命令 ID 与历史扩展字段。

---

## 10. Command Palette 搜索与排序策略

- **入口**：`Ctrl+Shift+P` / `Cmd+Shift+P`、主窗口顶部工具栏 `Commands` 图标按钮、`WelcomeScreen` 主操作区 `Command Palette…` 按钮（均动态展示当前绑定）。
- **6 级稳定排序**（`scoreCommandPaletteItem`）：
  1. 精确标题匹配（含多词标题，始终排在首位）
  2. 标题前缀匹配（5000+）
  3. 标题词首前缀匹配（4000+）
  4. 标题子串匹配（3000+）
  5. 标题模糊子序列匹配（2000+，连续字符与词边界加权）
  6. 绑定快捷键、关键词/别名、分类、命令 ID、描述及多关键词组合匹配（1000+）
- **空搜索排序**：可用命令优先于禁用命令；当前会话最近成功执行的命令 ID 靠前（带 `Recent` 标签，仅存内存命令 ID，绝不记录 Commit Message、文件内容或代理凭据）；同分时保持注册表确定性顺序。
- **有搜索词时**，默认选中得分最高的结果。若 `Stage Selected File` 已禁用，按回车会显示原因，不会跳到 `Unstage Selected File`。
- **交互与焦点恢复**：支持 `↑/↓`、`Home/End`、`PageUp/PageDown`、`Enter`、`Escape`、鼠标悬停/点击及 CJK IME 组合保护；禁用项清晰显示原因且按 `Enter` 不执行；取消面板时使用 `focus({ preventScroll: true })` 安全恢复原焦点（不破坏 CodeMirror 选区/草稿/滚动），执行会打开弹窗或切换视图/焦点的命令时不反向抢夺焦点。

---

## 11. `settings.json` 结构与兼容方案

```json
{
  "version": 1,
  "appearance": {
    "theme": "system",
    "uiFontFamily": "system",
    "uiFontSize": 13,
    "codeFontFamily": "default",
    "codeFontSize": 12
  },
  "shortcuts": {
    "bindings": {
      "repository.refresh": "Mod+R",
      "changes.stageSelected": null
    }
  }
}
```

### 覆盖语义与向后兼容

- **只持久化覆盖项**：缺失键沿用默认快捷键；合法规范键使用自定义绑定；显式 `null` 表示用户主动解绑；恢复默认时从 `bindings` 移除。
- **兼容 M3 Part 6 旧字段与未知扩展**：`ShortcutSettings` 包含 `#[serde(flatten)] extra: BTreeMap<String, Value>`，旧测试/旧配置中的 `"shortcuts": { "openSettings": "Ctrl+," }` 及未来嵌套扩展字段原样保留；未识别但格式合法的命令 ID（如 `"future.command": "Mod+Shift+Y"`）跨更新与重置全部保留。合法 ID 下的对象或数组形式绑定会触发提示，只保留在磁盘上，不会进入运行时。读取配置时同样检查编辑器保留组合键和焦点导航键。
- **安全边界与容错**：Rust 端对命令 ID（`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$`）和组合键白名单做严格校验，拒绝任意 Shell 字符、脚本、多键序列和非法类型；读取到损坏条目时安全忽略并回退默认（同时提示非阻塞警告），不破坏其余配置；继续沿用原子写 + `fsync`、损坏备份、外部变更检测、未来版本（`version > 1`）只读保护以及与 `repos.json` 的完全隔离。

---

## 12. 外观与快捷键并发保存设计

- **后端统一锁与单调序号**：`SettingsStore` 复用同一 `Mutex` 与共享 `last_client_seq`；`update_appearance` / `reset_appearance` / `update_shortcuts` / `reset_shortcuts` 各自只修改所属分区并原子写盘，旧序号请求不会覆盖新状态。
- **前端分区共享队列**（`src/stores/settingsStore.ts`）：
  - 维护单一单飞 `drainSaveQueue()` 与统一递增 `dispatchSeq`（每次真正发出 IPC 时分配，并在 `loadSettings()` 后从 `lastClientSeq` 续接，避免 120ms 防抖的字号滑块与立即落盘的快捷键发生序号倒挂）。
  - `appearance` 与 `shortcuts` 各自维护独立的 `EditSeq`、`PersistedSeq`、`Pending` 标记、`SaveStatus` 与 `SaveError`。
  - 任一分区响应返回时绝不覆盖另一分区较新的实时预览；任一分区保存失败时，聚合 `saveStatus` 保持 `"error"` 且不因另一分区保存成功而被静默掩盖。
  - `SettingsDialog` 关闭与窗口退出（`onCloseRequested`）均调用 `flushPendingSave()` 清空防抖定时器并等待全部待落盘分区完成。

---

## 13. Git 写操作与过期上下文保护

- **Command Palette 上下文快照**：打开面板前即调用 `captureCommandSnapshot()` 冻结 `repoId`、视图、选中文件与区域、选中提交 OID、冲突路径以及 Diff 的 `targetKey`、`patchId`、选区引用和计数。相同行数的另一组选区也会使原命令失效。
- **执行前二次实时校验**：执行前重新核对活动仓库是否变更或关闭、冲突文件是否变更、Diff `patchId` 是否过期、选中文件/提交是否仍匹配以及是否存在其他弹窗抢占控制权；过期命令直接拦截并给出明确警示，绝不将旧仓库命令误施于新仓库。
- **文件列表焦点**。默认 `Space` 只在文件列表内处理整文件暂存和取消暂存。选中行仍可见时，点击标题或切到 Diff 会退出文件列表快捷键上下文。
- **面板打开期间发生外部修改**。会改变仓库状态的仓库命令在执行前检查状态查询是否更新、失效或正在刷新。对有完整文本补丁的单文件暂存和取消暂存，后端取得仓库写锁后还会重新计算对应工作区或索引补丁，发现差异则拒绝写入。普通按钮和直接快捷键沿用原有行为。
- **危险操作不降级确认**：Cherry-pick、Revert、Interactive Rebase、Discard、Create Branch、Save Stash、Fetch/Pull/Push 等命令均默认无快捷键，且触发时统一进入既有预览/确认弹窗，绝不跳过任何安全门禁。
- **防重复写入**：全局分发器默认拦截 `event.repeat`，结合现有 `busyKey` / `committing` / `busyRef` 与后端每仓库写锁，长按 `Space` 或 `Ctrl+Enter` 不会造成反复暂存或重复提交。

---

## 14. 原有快捷键迁移情况

- **统一迁移至 Command Dispatcher**：
  - 原 `App.tsx` 的两个独立 `window` `keydown` 监听（`F5` 刷新与 `matchAppShortcut` 的 `Ctrl/Cmd+K/O/W/,/1..9`、`Ctrl+Tab`/`Ctrl+Shift+Tab`）全部合并至唯一引用计数 `attachGlobalCommandDispatcher()`。
  - 原 `ChangesPanel.tsx` 的硬编码 `handleCommitKeyDown`（`Ctrl/Cmd+Enter`）迁移为 `changes.commit`。
  - 原 `ConflictEditor.tsx` 的 `F7`、`Shift+F7`、`Ctrl/Cmd+S`、`Ctrl/Cmd+Shift+S`、`Ctrl/Cmd+F` 全部迁移为 `conflict.*` 命令。
- **全仓动态提示迁移**：`App.tsx`、`WelcomeScreen.tsx`、`RepoTabBar.tsx`、`QuickSwitcher.tsx`、`SettingsDialog.tsx`、`ChangesPanel.tsx`、`CommitGraphView.tsx`、`ConflictToolbar.tsx`、`ConflictNavigator.tsx`、`ConflictResultToolbar.tsx`、`ConflictEditor.tsx`、`Sidebar.tsx`、`WorktreesSection.tsx`、`RebaseMessageDialog.tsx` 与 `repoRefresh.ts` 已全面接入 `useCommandShortcutLabel` / `formatShortcut`，自定义后实时同步，解绑后隐藏徽标或调整提示文案。

---

## 15. 保留的局部键盘事件及原因

以下局部键盘监听属于组件内部无障碍导航、模态关闭或编辑器原生编辑能力，特意保留在各自组件内而不强行上提为全局可重绑命令：

| 组件 | 保留按键 | 原因 |
| --- | --- | --- |
| `SettingsDialog` / `ConflictDialog` / `ActionDialog` / `CommitOperationDialog` / `RepoManagerDialog` / `WorktreeDialogs` / `SubmoduleDialogs` / `LfsManagerDialog` | `Escape` / `Tab` 焦点循环 | 顶层模态关闭与无障碍焦点陷阱 |
| `QuickSwitcher` / `CommandPalette` | `↑/↓/Home/End/PageUp/PageDown/Enter/Escape` | 浮层自身列表导航与执行/取消 |
| `CommitContextMenu` / `FileContextMenu` / `RepoTabBar` / `WorktreesSection` / `SubmodulesSection` / `BlameCommitPopover` | `↑/↓/Home/End/Escape/Tab` | 右键菜单与 Popover 内部键盘导航 |
| `ChangesPanel` / `CommitGraphView` / `DiffViewer` / `FileHistoryList` | `↑/↓/Home/End/PageUp/PageDown/Enter`（及 Diff 内 `Space` 勾选单行） | 虚拟列表与行选区局部焦点导航（Diff 内 `Space` 阻断冒泡以防误触整文件暂存） |
| `RebasePlanDialog` / `RebaseMessageDialog` | `Alt+↑/↓`（计划重排）、`Mod+Enter`（Rebase 消息提交） | 模态弹窗内专用表单编辑交互 |
| `ConflictEditor`（仅 `Escape`） & CodeMirror 6 (`ConflictResultEditor` / `ConflictPane` / `HistoricalFileViewer`) | `Escape` 退出合并编辑器；CodeMirror 原生 `defaultKeymap` / `historyKeymap` / `searchKeymap` / `indentWithTab` | 保护未保存草稿关闭确认与完整代码编辑体验 |

---

## 16. 自动化测试结果

以下为 Linux x86_64 环境下全部检查命令的最终实测结果：

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 严格检查 | `pnpm typecheck` | 通过（0 错误） |
| 前端 Vitest 单元测试 | `pnpm test` | **33 个测试文件、215 项测试全部通过**（较基线 28 文件 177 项新增 **5 个文件、+38 项测试**） |
| 前端生产构建 | `pnpm build` | 通过，Vite 提示主包压缩前约 580 kB，超过 500 kB 提示阈值 |
| Rust 代码格式检查 | `cargo fmt --all -- --check` | 通过 |
| Rust Clippy 静态检查 | `cargo clippy --workspace --all-targets -- -D warnings` | 通过（0 警告） |
| Rust 全量单元与集成测试（含强制 Git LFS） | `TINE_REQUIRE_GIT_LFS=1 cargo test --workspace`（临时 PATH 中 Git LFS 3.4.1） | **319 项测试全部通过**（`tine_lib` 50 项含 17 项 settings 测试，`tine-git` 269 项，排除嵌套子进程重复报告；较基线 +5 项） |
| Git 空白与冲突标记检查 | `git diff --check` | 通过 |
| 语义颜色审计（新增 UI） | 扫描 `src/features/commands/` 与 `KeyboardShortcutsPanel.tsx` | 0 处硬编码 Tailwind 原始色板或 `#hex` 字面量 |

合计 **534 项自动化测试全部通过**（0 失败，0 跳过）。

### 本阶段新增自动化测试清单

- `src/lib/shortcutModel.test.ts`（7 项）：解析/序列化往返、非法/注入/纯修饰键拒绝、跨平台修饰键映射与指纹等价、Win/Linux 与 macOS 展示、WebKit `ISO_Left_Tab`/CJK 标点/顶排与小键盘区分、IME/keyCode 229/AltGraph/repeat/`defaultPrevented` 保护、录制便携 `Mod` 归一。
- `src/commands/commandRegistry.test.ts`（9 项）：59 个命令 ID 唯一性与默认零冲突、StrictMode 双挂载/注销、活动仓库与挂起仓库隔离、**M3 Part 6 回归用例**（Settings 盖住 ConflictEditor 且焦点在 `document.body` 时屏蔽全部默认与自定义快捷键）、录制器/输入框/CodeMirror 优先级、高优先级阻断禁止回退、Command Palette 过期快照拦截、错误捕获、WebKitGTK 反向焦点循环。
- `src/commands/commandConflict.test.ts`（6 项）：上下文重叠与互斥矩阵、互斥上下文复用、精确/顺序/大小写/别名/跨平台迁移冲突、恢复默认引发冲突检测、系统保留键与编辑器安全校验、快捷键面板搜索与 4 类筛选。
- `src/features/commands/commandPaletteModel.test.ts`（4 项）：空搜索可用+最近优先排序、6 级打分与多词/模糊/快捷键反查、空结果与导航/焦点恢复规则、禁用的精确命中项不会误选反向操作。
- `src/commands/gitWorkflowShortcuts.test.ts`（7 项）：焦点移出、补丁与选区过期、同级快捷键冲突、`Space` 单次暂存与防 `repeat` 震荡、部分暂存 Staged/Unstaged 区分、Diff 焦点不误触整文件暂存、原生控件保护、`Ctrl+Enter` 防重复提交、改绑 `Mod+R` 使 `F5` 失效并阻断整页刷新、只读历史 Diff 与挂起仓库隔离。
- `src/stores/settingsStore.test.ts`（+3 项，共 11 项）：防抖字号滑块与立即快捷键交叉保存、外观与快捷键重置相互隔离且保留未知命令 ID、单分区失败不被另一分区成功掩盖及原子冲突替换。
- `src/lib/settingsModel.test.ts`（+2 项，共 7 项）：持久化绑定的保留键检查、快捷键覆盖归一化、校验与有效绑定合并。
- `src-tauri/src/settings.rs`（+4 项，共 17 项）：结构化绑定保留、快捷键保存/重读/显式 `null` 解绑/旧字段与未知 ID 保留、非法与注入字符串净化与拒绝、外观与快捷键共享序号/外部修改/未来版本只读保护及 `repos.json` 隔离。
- `src-tauri/src/commands/mod.rs`（+1 项）验证单文件命令分别复核工作区与暂存区内容。

---

## 17. 真实桌面验证记录

### 独立复核与修复后复测

在 Linux x86_64 的 1360×860 Xvfb 会话中，使用重新打包的 DEB、隔离配置和三个临时仓库进行复核。下表记录本轮复测。后文 A–I 与第 18 节保留开发阶段的原始记录。

| 检查场景 | 修复后的实测结果 |
| --- | --- |
| 文件列表焦点 | 选中文件再单击标题，按空格后索引仍为空。回到文件列表按空格可暂存，再按可取消暂存。 |
| 禁用的命令 | 文件已暂存时搜索完整的 `Stage Selected File` 并回车，面板显示禁用原因，索引内容不变。 |
| 面板打开后改写同一路径 | 在另一个进程中追加文本，分别立即执行和等待刷新后执行暂存。两次均提示内容过期，`git diff --cached` 为空。重新打开面板后可正常暂存。 |
| 部分暂存与仓库隔离 | 在两个改动块中只选第一处的删除行和新增行，执行 `Stage Selected Lines` 后 `git status --short` 为 `MM`，缓存差异仅包含第一处。在另一个仓库按 `Ctrl+Enter` 只新增一个提交，原仓库 HEAD 未变。 |
| 快捷键设置 | 把刷新改为 `Ctrl+R`，重启后绑定仍有效。再次录制 `Ctrl+Shift+R`，按 `Tab`、`Shift+Tab` 和回车成功保存。外观扩展、旧快捷键字段和未知命令仍在。 |
| 冲突编辑器 | 在结果区输入草稿，打开设置或命令面板，再按保存及保存并解决快捷键。通过 `cmp` 确认磁盘文件未变。关闭弹窗后在结果区按 `Ctrl+S` 成功写入草稿，Git 仍显示 `UU`。 |

### 开发阶段验证环境与方法

- 构建真实安装包：`pnpm tauri build --bundles deb` → 生成 `target/release/bundle/deb/Tine_0.1.0_amd64.deb`（9.79 MiB），解包至隔离临时目录运行。
- 运行环境：Linux x86_64、`xvfb-run`（1360×860 与 960×700）、`dbus-run-session`、`GTK_IM_MODULE=gtk-im-context-simple`、`WEBKIT_DISABLE_DMABUF_RENDERER=1`、`LIBGL_ALWAYS_SOFTWARE=1`、临时 `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_CACHE_HOME` 与隔离临时 Git 仓库，使用 X11 `libXtst` 注入真实键盘组合与鼠标交互，逐张人工审阅 PNG 截图并以 Git CLI 与磁盘 SHA-256 校验真实结果。
- 实测期间通过截图发现并立即修复了 3 项真实视觉细节后重打包复测通过：
  1. `SettingsDialog` 左侧导航 `sm:w-52` 下 `Keyboard Shortc…` 轻微截断 → 调整为 `sm:w-60` 与 `max-w-[960px]` 后 13px 与 18px 均完整展示。
  2. `KeyboardShortcutsPanel` 表头与行内固定列宽对齐偏差及搜索占位符裁切 → 统一列模板与精简占位符，窄屏下 `Context` 列在 `< lg` 折叠。
  3. `CommandPalette` 非空搜索框右侧出现两个相同 `×` 图标 → 将清除按钮改为 `Clear | ×` 明确区分。

### 场景 A–I 桌面验收汇总

| 场景 | 实测动作 | 真实结果 |
| --- | --- | --- |
| **场景 A（命令面板）** | 无仓库欢迎页按 `Ctrl+Shift+P` → 搜索并打开 Settings → `Esc` 关闭 → 搜索 `Refresh Repository` 验证禁用提示与按 `Enter` 不关闭 | **通过**：可用/禁用原因清晰展示，键盘导航与 `Esc` 正常 |
| **场景 B（快捷键自定义）** | 打开 Keyboard Shortcuts → 搜索 `Refresh Repository` → 录制 `Ctrl+R` 保存 → 检查 `settings.json` 与 Command Palette 动态显示 `Ctrl+R` → 按 `Ctrl+R` 刷新（无整页重载）→ 重启验证持久保存 | **通过**：`settings.json` 精准写入 `"repository.refresh": "Mod+R"` 且无 `.tmp-*` 残留，Command Palette 实时显示 `Ctrl+R` |
| **场景 C（冲突与录制）** | 打开仓库后进入录制器按 `Ctrl+W` → 验证未关闭标签且弹出与 `Close Current Repository` 的冲突提示 → `Esc` 取消保留原绑定 → 重新录制确认 `Replace & Unbind` → 重启后验证 → 点击 `Reset All Shortcuts` 确认恢复 | **通过**：原子更新目标命令并写入 `"repository.close": null`，重置全部后仅清除快捷键覆盖并保留 `theme: "dark"` |
| **场景 D（Local Changes 与提交）** | 隔离仓库中键盘选中文件按 `Space` 暂存（`A  gamma.txt`）→ Command Palette 聚焦 Commit Message → 输入消息按 `Ctrl+Enter` → `Space` 取消暂存验证 | **通过**：Git CLI 验证 `rev-list --count HEAD` 由 `1` 增至 `2`，最新提交为 `feat: commit via keyboard shortcut` |
| **场景 E（Diff 与提交图）** | 5,200 提交仓库键盘 `↓`/`PageDown`/`Home` 导航、`Ctrl+F` 搜索 `Commit 5190`、Command Palette 清除搜索；多行 Diff 键盘 `Home`/`↓`/`Space` 仅选前 2 行并执行 `Stage Selected Lines` + `Switch to Side-by-Side Diff` | **通过**：`git status --porcelain` 为 `MM alpha.txt`，`git diff --cached` 仅含第 1 行改动、第 5 行保留在未暂存 Split Diff 中 |
| **场景 F（冲突编辑器与模态保护）** | 真实合并冲突打开 3-Way 编辑器并输入草稿 → 打开 Settings 点击空白标题区按 `Ctrl+S`/`Ctrl+Shift+S`/`F7`/`F5` → 打开 Command Palette 按 `Ctrl+S` → 改绑 `Save Conflict Result` 为 `Alt+S` → 关设置后验证草稿保留、旧 `Ctrl+S` 无效、新 `Alt+S` 写入工作树且保持 `UU`、CodeMirror `Ctrl+Z`/`Ctrl+Shift+Z` 正常 | **通过**：Settings 与 Command Palette 下磁盘文件 SHA-256 逐字节一致；改绑后旧 `Ctrl+S` 字节未变，新 `Alt+S` 保存草稿并保持 `UU conflict.txt`，Undo/Redo 完整可用 |
| **场景 G（多仓库隔离）** | 打开双仓库，在 Tab 1 输入提交草稿 `REPO_A_DRAFT_KEEP` → `Ctrl+2` 切到 Tab 2 → `Space` 暂存并 `Ctrl+Enter` 提交 → `Ctrl+1` 切回 Tab 1 | **通过**：Tab 2 新增提交 `repo b isolated commit`，Tab 1 提交数未变且草稿 `REPO_A_DRAFT_KEEP` 完好 |
| **场景 H（配置兼容与只读）** | 预置 M3 Part 6 `settings.json` + `customAppearanceExt` + 旧 `shortcuts.openSettings` + `future.unknownCmd` + 顶层 `git`/`language` → Command Palette 切换 Light 主题；另测 `version: 99` 只读保护与 `repos.json` 隔离 | **通过**：全部未知/旧字段原样保留，`repos.json` 零 `shortcuts` 混入，`version: 99` 原盘逐字节未改 |
| **场景 I（双主题与性能）** | 核验 Light / Dark 下 Command Palette、Keyboard Shortcuts、录制器、冲突警告及 18px 大字号可读性；5,200 提交仓库连续执行 10 轮面板开关搜索与多轮标签切换 | **通过**：详见第 18 节性能实测数据 |

---

## 18. 性能观察

基于 `git fast-import` 生成的 **5,200 条提交**隔离测试仓库（双标签同时打开 `repo-perf` 与 `repo-b`），在 Linux x86_64 release DEB 二进制（`xvfb-run` 1360×860）下实测：

| 阶段 | 耗时 | 进程 RSS | 线程数 | 活跃子 `git` 进程 |
| --- | --- | --- | --- | --- |
| 5,200 提交仓库首屏加载完成（基线） | 首屏 `first page 19ms` | `165,772 KiB`（~161.9 MiB） | `27` | `0` |
| 连续 10 轮 `Ctrl+Shift+P` 打开 → 输入搜索 → `Esc` 关闭 | `9.17 s`（含自动化输入节拍） | `174,972 KiB`（`+9.0 MiB`） | `26` | `0` |
| 连续 4 次 `Ctrl+Tab` / `Ctrl+Shift+Tab` 仓库标签往返切换 | `2.86 s` | `176,492 KiB`（相对基线 `+10.5 MiB`） | `27` | `0` |

观察结论：命令注册与快捷键匹配全程在前端内存中完成，不创建重复 `window` 监听器、不重建 `QueryClient` 或 CodeMirror 编辑器、不在面板搜索或快捷键修改时触发额外 `git` 子进程，线程数与内存保持平稳。

---

## 19. 已知限制与未验证平台

1. **Windows / macOS 真机未实测**：本阶段所有桌面实测均在 Linux x86_64（WebKitGTK + Xvfb）完成。macOS 的 `⌘` / `⌃` 修饰键实际事件流、Option 组合字符行为以及 Windows WebView2 对 `AltGr` / `Ctrl+R` 的原生交互拦截仍需在对应真机环境补充实测（纯函数匹配与展示逻辑已通过自动化单测覆盖）。
2. **仅支持单次组合键**：多段按键序列（如 `Ctrl+K Ctrl+S`）留待后续扩展，当前解析器明确拒绝多键序列。
3. **无窗口管理器 Xvfb 下的初始窗口尺寸**：Tauri 默认配置窗口尺寸为 `1360×860`（最小 `960×640`），无 WM 的 `960×700` Xvfb 会话中窗口无法被 WM 自动缩窄，故 18px 大字号下的面板可读性已通过实机截图验证，窄窗口响应式列折叠（`lg:` 断点）依据 Tailwind 断点规则实现。
4. **未接入外部中文输入法引擎真机候选框**：Xvfb 环境使用 `gtk-im-context-simple`，CJK IME 组合态（`isComposing`、`nativeEvent.isComposing`、`keyCode === 229`、`compositionstart`/`compositionend`）已通过单元测试与全路径保护实现，真实 Fcitx5 / IBus / macOS Pinyin / Windows IME 候选框体验需在真机桌面复核。
5. **外部修改检测范围**。二进制、缺少补丁 ID 的文件和批量命令依赖状态刷新与原有 Git 操作检查。外部进程不受 Tine 写锁约束，补丁复核与 Git 实际写入之间仍可能发生修改。强制预览的超大文本若超过默认复核上限，面板会拒绝本次操作。

---

## 20. 后续国际化（M3 Part 8）接入方式

- 所有持久化快捷键均以稳定的语言无关 `CommandId`（如 `repository.refresh`、`conflict.save`）作为配置键，从不依赖英文标题。
- 静态命令定义集中于 `src/commands/commandDefinitions.ts`，分类与上下文显示名集中于 `COMMAND_CATEGORY_META`、`CONTEXT_LABELS` 与 `SETTINGS_COPY`；后续接入 i18n 时仅需为 `title`、`description`、`keywords` 增加翻译键解析（同时保留英文别名关键词以便中英文混合检索），无需迁移任何 `settings.json` 数据。

---

## 21. 开发者如何新增一个命令及其默认快捷键

1. **声明稳定 ID**：在 `src/commands/commandTypes.ts` 的 `CommandId` 联合类型中添加新 ID（例如 `"diff.nextHunk"`），如需要新图标同步添加到 `CommandIconId` 并在 `CommandPalette.tsx` 映射。
2. **添加静态定义**：在 `src/commands/commandDefinitions.ts` 的 `COMMAND_DEFINITIONS` 中新增条目，配置 `category`、`title`、`description`、`keywords`、`defaultShortcut`（无默认则设为 `null`）、`contexts`、`allowCustomShortcut`、`showInPalette`、`affectsRepoState`、`allowInEditable`（仅当必须在输入框/编辑器内生效时设置）与 `managesFocus`。
3. **注册运行时处理器**：在拥有对应真实业务逻辑的组件中使用 `useCommandHandlers(repoId, { "diff.nextHunk": { getAvailability, validateSnapshot, execute } })`，严格复用已有操作逻辑并在涉及写操作时校验快照与忙态。
4. **接入动态提示（如有 UI 按钮）**：在按钮 Tooltip 或菜单中使用 `useCommandShortcutLabel("diff.nextHunk")` 与 `formatWithShortcut(...)`，确保用户改绑或解绑后界面自动同步。
5. **运行校验**：执行 `pnpm typecheck && pnpm test`；`commandRegistry.test.ts` 会自动校验命令 ID 唯一性及默认快捷键在 Windows/Linux 与 macOS 双平台下均无未声明冲突。
