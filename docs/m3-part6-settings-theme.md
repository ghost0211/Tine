# M3 Part 6：全局设置中心与主题系统

本文档记录 Tine **M3 Part 6（全局设置中心与主题系统）** 的架构设计、配置契约、主题与排版实现、全应用迁移与颜色审计、自动化测试及 Linux 真实 Tauri 桌面验证结果。

---

## 1. 阶段范围与非目标

### 本阶段交付范围

1. **应用级全局设置中心（Settings Center）**：统一入口、可扩展分类导航（`Appearance` / `Code & Diff`）、实时预览、恢复外观默认值、键盘导航与焦点恢复。
2. **独立的 `settings.json` 配置系统**：存放于 Tauri 标准 `app_config_dir()`，与 `repos.json` 职责隔离，支持原子写入、校验、未知字段保留、损坏备份、未来版本只读保护与类型安全 IPC。
3. **System / Light / Dark 三种主题模式**：即时生效、响应系统主题变化、正确区分 OS 主题与应用固定覆盖、协调原生窗口主题与 CSS `color-scheme`。
4. **全应用语义化颜色体系与明暗迁移**：基于 Tailwind CSS 4 `@theme inline` + CSS Variables 覆盖所有应用框架、Git 核心工作流、高级 Git 操作及 M3 既有模块，并完成全仓颜色审计。
5. **CodeMirror 6 动态双主题与语法高亮**：基于 `Compartment` 动态重配置，切换主题或字号时不销毁重建编辑器、不丢失编辑内容或撤销历史。
6. **可配置 UI / 代码字体与字号**：提供跨平台及中英文混排字体栈、预设字体与字号调节（UI 11–18px / 代码 10–24px），并联动所有虚拟列表与提交图 SVG 几何尺寸。

### 明确非目标（留待后续阶段）

- 完整快捷键自定义与冲突编辑体系
- 完整命令面板
- 全应用国际化与多语言包迁移（本阶段新增文案集中管理以便后续接入）
- Git 可执行文件路径配置与 Git 用户身份管理
- 高级 Diff 偏好（外部 Diff 工具、自定义上下文行数等）
- 自动更新、多平台正式发行与代码签名
- 插件系统、在线主题市场或允许用户注入任意 CSS 的自定义主题机制
- 改造现有 Git 引擎或重做代理 / Submodule / Worktree / LFS 逻辑

---

## 2. 设置中心入口与交互

### 入口位置

- **主窗口顶部栏**：右上角 `Settings` 按钮（含 `lucide-react` `Settings` 图标、Tooltip、无障碍 `aria-label` 与平台快捷键提示）。
- **无仓库欢迎页（`WelcomeScreen`）**：主操作区 `Settings…` 按钮（附带快捷键徽标），未打开任何仓库时也可直接配置主题与字体。
- **配置异常提示条**：当启动检测到损坏配置或未来版本保护时，顶部警告横幅提供快捷 `Settings` 按钮直达设置中心。
- **全局快捷键**：Windows / Linux 使用 `Ctrl+,`，macOS 使用 `Cmd+,`（由 `src/app/shortcuts.ts` 的 `matchAppShortcut` 统一解析）。

### 快捷键与模态保护

- 遵循既有全局快捷键上下文规则：在 `<input>`、`<textarea>`、`<select>`、`contentEditable`、CodeMirror 编辑器、IME 输入法组合态（`isComposing` / `keyCode === 229`）、右键菜单或其他 `[data-tine-modal="true"]` 模态弹窗打开时不触发。
- 与 `Ctrl/Cmd+K`（快速切换）、`Ctrl/Cmd+O`（打开仓库）、`Ctrl/Cmd+W`（关闭标签）、`F5`（刷新）等无冲突。
- 设置弹窗采用单实例开关（`settingsStore.settingsOpen`），重复按下快捷键或点击入口不会打开多个重复弹窗。

### 界面结构与交互语义

- **布局**：固定协调高度 `h-[min(86vh,680px)]`、最大宽度 `max-w-4xl`，左侧分类导航（窄视口自动折叠为顶部横向标签栏），右侧可滚动内容区，底部状态与操作栏固定不跳动。
- **激活分类**：`Appearance`（主题模式、UI 字体与字号、中英文混排实时界面预览）与 `Code & Diff`（代码字体与字号、语法高亮/Diff/CJK/Tab 实时代码预览）。未实现的后续分类仅保留在类型注册表中，不展示空的不可点击项或 "Coming Soon" 占位页。
- **键盘导航与焦点恢复**：打开时记录触发元素并聚焦当前分类标签；分类列表支持 `ArrowUp` / `ArrowDown` / `Home` / `End` 切换；`Escape` 或点击遮罩关闭弹窗并自动刷新挂起防抖写入，关闭后恢复焦点至原触发控件。
- **即时生效 + 串行合并保存**：所有修改立即更新应用外观预览，同时通过单飞串行队列（滑块拖动附 120ms 防抖，按钮/主题点击即时落盘）写入 `settings.json`。底部清晰展示 `Saving…` / `Saved` / `Save failed` / `Read-only` 状态；保存失败时展示明确错误横幅并提供 **Retry Save** 与 **Revert**（完整回退至已持久化状态）；**Reset Appearance Defaults** 仅重置 `appearance` 字段，不影响其他扩展配置。

---

## 3. `settings.json` 文件位置与数据结构

### 文件位置

存储在 Tauri 标准 `app_config_dir()`（应用标识 `io.github.ghost0211.tine`）下，与 `repos.json` 同级且职责完全独立：

- Linux：`$XDG_CONFIG_HOME/io.github.ghost0211.tine/settings.json`（默认 `~/.config/io.github.ghost0211.tine/settings.json`）
- macOS：`~/Library/Application Support/io.github.ghost0211.tine/settings.json`
- Windows：`%APPDATA%\io.github.ghost0211.tine\settings.json`

禁止将主题、字体等应用级全局偏好重复写入 `repos.json` 的任何仓库条目；前端 IPC 不可指定任意路径。

### JSON Schema（Version 1）

```json
{
  "version": 1,
  "appearance": {
    "theme": "system",
    "uiFontFamily": "system",
    "uiFontSize": 13,
    "codeFontFamily": "default",
    "codeFontSize": 12
  }
}
```

- 顶层 `AppSettings` 与嵌套 `AppearanceSettings` 均携带 `#[serde(flatten)] extra: BTreeMap<String, Value>`，未知顶层模块（如未来 `git`、`language`、`shortcuts`）及 `appearance` 内未知嵌套字段在读取、更新和恢复默认值时均原样保留。

---

## 4. 默认值、校验规则与配置兼容策略

| 字段 | 默认值 | 允许范围 / 枚举 | 校验与回退策略 |
| --- | --- | --- | --- |
| `version` | `1` | 非负整数 | 缺失默认 `1`，`0` 按旧版兼容读取，`> 1` 触发未来版本只读保护，非整数按损坏处理 |
| `appearance.theme` | `"system"` | `"system"` \| `"light"` \| `"dark"` | 读取非法值时回退 `"system"` 并提示；写入非法值时拒绝并返回 `InvalidInput` |
| `appearance.uiFontFamily` | `"system"` | 预设 ID 或 1–120 字符安全字体名 | 拒绝控制字符及 `;{}()"'\/<>`\` 等 CSS 注入字符；读取非法值回退 `"system"` |
| `appearance.uiFontSize` | `13` | 整数 `11..=18`（px） | 读取越界回退 `13`；写入越界返回 `InvalidInput` |
| `appearance.codeFontFamily` | `"default"` | 预设 ID 或 1–120 字符安全字体名 | 同 `uiFontFamily` 安全校验；读取非法值回退 `"default"` |
| `appearance.codeFontSize` | `12` | 整数 `10..=24`（px） | 读取越界回退 `12`；写入越界返回 `InvalidInput` |

### 兼容性与升级策略

- **首次升级无 `settings.json`**：不阻止启动、不强制写入文件，直接使用紧凑桌面默认配置（`theme: "system"`、`uiFontSize: 13`、`codeFontSize: 12`），直到用户首次修改设置时才按需落盘。
- **缺失字段**：部分字段缺失时自动补齐合理默认值，保留已有合法字段与未知扩展字段。
- **损坏配置**：文件读取失败时禁用保存。UTF-8 / JSON 解析失败时，将原始损坏文件备份为同目录 `settings.json.corrupt-<timestamp>-<seq>`，加载默认配置并向界面返回非阻塞警告；若备份本身失败，则自动禁用保存以免覆盖原始文件。
- **未来版本保护**：检测到 `version > 1` 时，尽量从文件中尽力读取兼容的 `appearance` 字段供展示，同时将 `canSave` 置为 `false` 并拒绝所有写入/重置操作，绝不静默覆盖高版本配置。
- **与 `repos.json` 互不干扰**：`SettingsStore` 与 `ConfigStore` 拥有独立文件、独立互斥锁与独立状态，互不影响旧版 `repos.json` 读取与保存。

---

## 5. 配置原子写与失败保护

在 `src-tauri/src/config.rs` 中抽取通用 `pub fn atomic_write(dir: &Path, target: &Path, bytes: &[u8]) -> std::io::Result<()>` 供 `ConfigStore`（`repos.json`）与 `SettingsStore`（`settings.json`）共享，保持原有 `repos.json` 行为零回归：

1. 自动确保父目录存在。
2. 在同目录创建唯一临时文件（`.<name>.tmp-<pid>-<counter>`）。
3. 写入完整字节并调用 `file.sync_all()` 刷盘。
4. 执行原子替换：Unix 使用 `fs::rename` 并对父目录执行 `sync_all()`；Windows 使用 `rename` 并在目标占用时采用有限次退避重试，不预先删除目标文件。
5. 任意步骤失败时自动清理残留临时文件，保留原有效配置文件不被破坏。
6. **并发与乱序保护**：Rust `SettingsStore` 内部持有互斥锁串行读写，并跟踪单调递增的 `last_client_seq`；前端 `settingsStore` 维护单飞写队列与递增 `editSeq`，连续快速修改自动合并（coalescing），过期/乱序请求在后端直接返回最新状态而不覆盖较新的用户选择。

---

## 6. IPC 与前端状态架构

### Tauri Commands（`src-tauri/src/commands/settings.rs`）

- `get_app_settings(reload?: boolean) -> AppSettingsState`：返回当前设置快照、`lastClientSeq`、`revision`、`canSave`、`saveDisabledReason`、`notice` 以及 Rust 启动期在覆盖窗口主题前采集的 `systemTheme`。
- `update_appearance_settings(appearance, clientSeq?) -> AppSettingsState`：校验并持久化外观设置，保留顶层与嵌套未知字段。
- `reset_appearance_settings(clientSeq?) -> AppSettingsState`：仅将 `appearance` 恢复为默认值（保留 `appearance.extra` 与其他顶层配置段）。
- `sync_window_theme(theme) -> WindowThemeSyncResult`：同步原生 Tauri 窗口主题（`System -> None`、`Light -> Some(Light)`、`Dark -> Some(Dark)`），切回 `System` 时返回 OS 主题辅助对账。

### 前端模块划分

- `src/lib/settingsModel.ts`：默认值、预设字体表、字段校验与归一化、CSS 字体栈解析。
- `src/lib/theme.ts`：主题解析、文档 DOM 属性与 CSS 变量应用、`subscribeSystemTheme` 监听管理、语义调色板镜像与 WCAG 2.1 对比度计算工具。
- `src/lib/layoutMetrics.ts`：根据 `uiFontSize` 与 `codeFontSize` 计算提交图、Diff、Blame、File History、LFS 文件列表行高与列宽的纯函数。
- `src/stores/settingsStore.ts`：独立应用级 Zustand Store，明确区分：
  - `appearance`（当前实时预览配置，含 `theme: ThemeMode`）
  - `persisted`（最后一次确认落盘的配置）
  - `systemTheme`（检测到的操作系统主题）
  - `resolvedTheme`（当前实际生效的 `"light" | "dark"`）
  - `loaded` / `loading` / `canSave` / `saveDisabledReason` / `loadNotice` / `saveStatus` / `saveError`
  - `settingsOpen` / `activeCategory`
- `src/main.tsx`：在 React 挂载前先应用默认 CSS 变量，并在有界超时（150ms）内等待 `loadSettings()` 完成，最大程度消除冷启动首屏错误主题闪烁。
- 严格隔离：主题与排版偏好完全不进入 `uiStore` 每仓库工作区状态，也不将 `localStorage` 作为正式配置唯一来源。

---

## 7. System / Light / Dark 解析与监听机制

- **解析公式**：`resolveEffectiveTheme(mode, systemTheme) = mode === "system" ? systemTheme : mode`。
- **DOM 同步**：`applyAppearanceToDocument` 统一设置 `data-theme="light|dark"`、`data-theme-mode="system|light|dark"`、`html.dark / html.light`、`document.documentElement.style.colorScheme` 以及 `--tine-font-ui`、`--tine-font-code`、`--tine-ui-font-size`、`--tine-code-font-size`。
- **区分 OS 主题与应用固定覆盖（关键修复）**：
  - 在 `src-tauri/src/lib.rs` `.setup()` 中，先调用 `window.theme()` 读取**未被应用覆盖前的真实操作系统主题**并存入 `AppState::initial_os_theme`，再根据 `settings.json` 调用 `window.set_theme(...)`。
  - 前端 `loadSettings()` 在固定 Light / Dark 启动时优先采信 Rust 采集的 `systemTheme`，避免 WebKitGTK 因窗口已被设为 Dark 而把 `matchMedia('(prefers-color-scheme: dark)')` 误判为 OS 主题。
  - 运行期由 `attachSystemThemeListener()` 以引用计数方式同时订阅 `window.matchMedia('(prefers-color-scheme: dark)')` 与 Tauri `getCurrentWindow().onThemeChanged(...)`，兼容 React 19 `StrictMode` 双挂载并在卸载时彻底清理。
  - 仅在切换到固定 Light / Dark 覆盖时置位 `syncingWindowOverride = true` 忽略自触发事件；当用户从固定模式切回 `System` 时立即以真实 `systemTheme` 渲染并放行 `set_theme(None)` 后的 `onThemeChanged` / `matchMedia` 对账，彻底避免从 Dark 切回 System 时停留在 Dark。

---

## 8. 语义化颜色 Token 分类

所有语义变量定义于 `src/index.css`（`:root, [data-theme="dark"]` 与 `[data-theme="light"]`，并附带无 `data-theme` 时的 `@media (prefers-color-scheme: light)` 首帧回退）：

- **基础界面层级**：`--tine-bg`、`--tine-surface`、`--tine-surface-subtle`、`--tine-panel`、`--tine-chrome`、`--tine-popover`、`--tine-overlay`、`--tine-border`、`--tine-border-subtle`、`--tine-border-strong`、`--tine-text-strong`、`--tine-text`、`--tine-text-secondary`、`--tine-text-muted`、`--tine-text-faint`、`--tine-text-disabled`。
- **交互与控件**：`--tine-hover`、`--tine-active`、`--tine-selected`、`--tine-selected-border`、`--tine-focus-ring`、`--tine-accent` / `-hover` / `-fg` / `-soft` / `-border` / `-text` / `-icon`、`--tine-control-bg` / `-hover`、`--tine-input-bg` / `-border`、`--tine-scrollbar-track` / `-thumb` / `-thumb-hover`。
- **语义状态**：Success、Warning、Danger、Info、Purple、Indigo、Orange 各提供 `-solid` / `-fg` / `-soft` / `-border` / `-text` / `-icon` 完整阶梯。
- **Git 文件状态**：`--tine-git-{added,modified,deleted,renamed,untracked,ignored,conflicted,staged,unstaged}-{bg,border,text}`。
- **Diff / Blame / 编辑器**：`--tine-diff-{add,del}-{bg,text,sign,inline}`、`--tine-diff-context-text`、`--tine-diff-hunk-{bg,text}`、`--tine-diff-{gutter,lineno,selected-bg,selected-border}`、`--tine-editor-{bg,text,gutter-bg,gutter-text,active-line,active-gutter,selection,cursor,search-match,search-match-selected,conflict-active-bg,conflict-active-border,conflict-resolved-bg,conflict-resolved-border,conflict-unresolved-bg,conflict-unresolved-border,conflict-ours-bg,conflict-theirs-bg,conflict-base-bg}`、`--tine-blame-{0..5}-{bg,meta,stripe,ring}` 与 `--tine-blame-uncommitted-*`。
- **提交图 8 轨道色板**：`--tine-lane-0` 至 `--tine-lane-7`，分别针对深色蓝灰基底与柔和浅灰基底调校，确保 8 条轨道、节点、合并连线与选中行均满足清晰辨识度（自动化测试验证全部 8 色在对应背景上均 `>= 3.0:1`，普通文本 `>= 4.5:1`）。

---

## 9. Tailwind CSS 4 适配规范

- 在 `src/index.css` 中使用 Tailwind CSS 4 `@theme inline` 将 `--tine-*` 映射为语义化工具类（如 `bg-bg`、`bg-panel`、`bg-surface`、`bg-chrome`、`bg-control-bg`、`border-border`、`text-text`、`text-text-muted`、`bg-accent`、`text-accent-fg`、`bg-danger-soft`、`text-git-added-text` 等），以及按 `--tine-ui-font-size` 联动的动态字号梯度（`--text-micro` / `--text-caption` / `--text-xs` / `--text-sm` / `--text-base` / `--text-lg` / `--text-xl`）。
- 统一原生表单与弹窗样式：设置 `color-scheme`、`accent-color: var(--tine-accent)`、`dialog::backdrop`、`<select>`/`<option>` 背景与文字色、WebKit 与标准滚动条样式。
- 严格遵守：**零 `!important` 覆盖、零 CSS `invert()` 反色滤镜、零组件双套 JSX**。

---

## 10. CodeMirror 6 动态主题与语法高亮实现

覆盖三个共用组件：`ConflictPane.tsx`、`ConflictResultEditor.tsx`、`HistoricalFileViewer.tsx`。

- `src/features/conflict/editorTheme.ts`：
  - 定义明暗双套 `EDITOR_SYNTAX_PALETTES`（关键词、函数、字符串、数字、类型名、注释、操作符、属性等均满足 WCAG AA `>= 4.5:1`）。
  - `createTineEditorTheme(resolvedTheme)` 通过 `EditorView.theme(..., { dark: resolvedTheme === "dark" })` 正确设置 CodeMirror 内部 `dark` 标志，样式全部引用 `--tine-editor-*`、`--tine-font-code` 与 `--tine-code-font-size` CSS Variables（覆盖行号、光标、选区、活动行、折叠占位符、搜索面板、Tooltip 与三方冲突块装饰类）。
  - `createTineHighlighting(resolvedTheme)` 为明暗分别构建 `HighlightStyle` 并以 `syntaxHighlighting(...)` 封装。
- **动态重配置（不销毁重建）**：三个编辑器组件均通过 `new Compartment()` 持有主题扩展；监听 `resolvedTheme` 变化时，通过 `view.dispatch({ effects: appearanceCompartment.reconfigure(createTineEditorAppearance(resolvedTheme)), annotations: Transaction.addToHistory.of(false) })` 就地更新。
- 效果：切换主题或字号时完整保留编辑器未保存文本、撤销/重做历史、光标与选区、滚动位置、已解决冲突块状态、当前活动冲突块与编辑器焦点。

---

## 11. 字体与字号适配策略

- **UI 字体（`uiFontFamily` / `uiFontSize: 11–18px`，默认 `13px`）**：
  - 预设：`System Default`、`Inter`、`Noto Sans`、`Segoe UI / SF Pro`、`Ubuntu / Cantarell`（兼容未知自定义字体名回退）。
  - 所有栈均包含跨平台与中英文混排回退链（`PingFang SC`、`Hiragino Sans GB`、`Microsoft YaHei`、`Noto Sans CJK SC`）。
  - 通过 `--tine-ui-font-size` 驱动 `@theme inline` 文本阶梯，全应用工具栏、侧边栏、提交列表、对话框、状态栏与表单自然缩放，无需引入大体积离线字体包。
- **代码字体（`codeFontFamily` / `codeFontSize: 10–24px`，默认 `12px`）**：
  - 预设：`System Monospace`、`JetBrains Mono`、`Fira Code`、`Cascadia Mono`、`Source Code Pro`、`IBM Plex Mono`。
  - 包含等宽 + CJK 回退链（`Sarasa Mono SC`、`PingFang SC`、`Microsoft YaHei`、`monospace`），保持中文、Tab 缩进与超长行横向滚动对齐。
  - 统一应用于 `DiffViewer`、`BlameViewer`、`HistoricalFileViewer`、`ConflictPane`、`ConflictResultEditor` 与 `CommandLogDrawer`。

---

## 12. 虚拟列表与提交图布局处理

`src/lib/layoutMetrics.ts` 统一计算行高与列宽。5 个 TanStack Virtual 列表通过 `useVirtualRowLayout` 在字号变化前记录首个可见行及行内偏移比例，重新测量后按新高度恢复位置。Diff 切换内容时也会刷新缓存，避免相同行数下沿用旧的 Hunk 高度。

| 组件 | 高度 / 列宽函数 | 默认值（UI 13px / Code 12px） | 最小值（11px / 10px） | 最大值（18px / 24px） |
| --- | --- | --- | --- | --- |
| `CommitGraphView` + `GraphLaneCell` | `commitGraphRowHeight(ui)` | `32px` | `28px` | `43px` |
| `DiffViewer`（代码行） | `diffLineRowHeight(code)` | `21px` | `18px` | `41px` |
| `DiffViewer`（Hunk 头） | `diffHunkRowHeight(code, ui)` | `28px` | `26px` | `48px` |
| `DiffViewer`（行号列宽） | `diffLineNumberWidth(code, compact)` | `44px` / `40px` | `44px` / `40px` | `89px` / `80px` |
| `BlameViewer` | `blameRowHeight(code, ui)` + `blameColumnMetrics` | `22px`（meta `250px`） | `19px`（meta `250px`） | `42px`（meta `415px`） |
| `FileHistoryList` | `historyListRowHeight(ui)` | `58px` | `52px` | `77px` |
| `LfsManagerDialog`（Files 列表） | `lfsFileRowHeight(ui)` | `40px` | `36px` | `53px` |

`GraphLaneCell` SVG 同步接收动态 `rowHeight`，节点圆心 `cy = rowHeight / 2`、贝塞尔曲线控制点随行高等比计算，确保 11–18px 下轨道连续无断线、无错位。

---

## 13. 全应用迁移范围与硬编码颜色审计结果

### 迁移覆盖范围

已完成 `src/` 全目录迁移，涵盖：

- **应用框架**：`index.html`、`src/index.css`、`App`、`WelcomeScreen`、`RepoTabBar`、`QuickSwitcher`、`RepoManagerDialog`、`Sidebar`、`CommandLogDrawer`、`ActionDialog`、状态栏与提示横幅。
- **Git 核心工作流**：`CommitGraphView`、`GraphLaneCell`、`CommitDetailPane`、`CommitContextMenu`、`RefDialog`、`ChangesPanel`、`DiffViewer`、`usePatchControls`、`SyncControls`、`StashGroup`。
- **高级 Git 操作**：`RepoOperationBanner`、`RebasePlanDialog`、`RebaseMessageDialog`、`rebasePlan.ts`、`CommitOperationDialog`、`ConflictEditor`、`ConflictPane`、`ConflictResultEditor`、`ConflictToolbar`、`ConflictResultToolbar`、`ConflictNavigator`、`ConflictDialog`、`BinaryConflictView`、`DeleteConflictView`、`ConflictResolutionView`、`FileHistoryView`、`FileHistoryList`、`FileHistoryToolbar`、`HistoryChangesPane`、`HistoryFilePane`、`HistoricalFileViewer`、`FileContextMenu`、`BlameViewer`、`BlameCommitPopover`、`historyModel.ts`。
- **M3 既有功能**：`RepoNetworkDialog`、`SubmodulesSection`、`SubmoduleDetailDialog`、`SubmoduleDialogs`、`SubmoduleChangeView`、`WorktreesSection`、`WorktreeDetailDialog`、`WorktreeDialogs`、`LfsSection`、`LfsManagerDialog`、`LfsDialogs`、`lfsModel.ts`、`format.ts`。

### 硬编码颜色审计结果

使用脚本扫描全部 `src/**/*.{ts,tsx,css}`（排除测试文件）：

- **残留 Tailwind 默认色板类名（`slate-*` / `emerald-*` / `white` / `black` 等）**：**0 处**（仅保留自定义语义 `@theme inline` 类，如 `bg-purple-soft`、`text-purple-text`、`bg-orange-soft` 等，均指向 `--tine-*` 变量）。
- **`!important` 与 `invert()` 滤镜**：**0 处**。
- **特意保留的非 Token 字面量颜色及原因**：
  1. `src/index.css` 与 `src/lib/theme.ts`：Light / Dark 语义色板权威定义源（由 `theme.test.ts` 校验一一同步）。
  2. `src/features/conflict/editorTheme.ts`：CodeMirror 6 Lezer 双主题语法高亮调色板 `EDITOR_SYNTAX_PALETTES`。
  3. `src/features/settings/SettingsDialog.tsx`（`ThemePreviewSwatch`，25 处）：设置页内静态 Light / Dark / System 缩略图卡片，必须独立于当前激活主题展示浅色与深色预览效果。
  4. `public/tine-icon.svg`：Tine 品牌应用图标（无需随明暗反色）。

---

## 14. 自动化测试结果

以下为独立核验修复后的 Linux 本地实测结果。

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| TypeScript 严格类型检查 | `pnpm typecheck` | 通过（0 错误） |
| 前端 Vitest 单元测试 | `pnpm test` | **28 个测试文件、177 条测试全部通过**（较基线新增 5 个文件、+29 条测试） |
| 前端生产构建 | `pnpm build` | 通过 |
| Rust 代码格式检查 | `cargo fmt --all -- --check` | 通过 |
| Rust Clippy 静态检查 | `cargo clippy --workspace --all-targets -- -D warnings` | 通过（0 警告） |
| Rust 全量单元与集成测试 | `cargo test --workspace` | **314 条测试全部通过**（`tine_lib` 45 条含 13 条 settings 测试，`tine-git` 269 条，嵌套进程重复报告不另计） |
| Git 空白字符与冲突检查 | `git diff --check` | 通过 |
| 强制 Git LFS 集成测试 | `TINE_REQUIRE_GIT_LFS=1 cargo test --workspace` | 通过，临时 PATH 中使用 Git LFS 3.4.1，与上一行合并执行 |

### 本阶段新增自动化测试覆盖

- **Rust（`src-tauri/src/settings.rs`，13 条）**：运行期文件外部修改保护、首次加载无文件、保存与重读、缺失字段默认值、非法主题与越界字号拒绝、顶层未知字段保留、嵌套未知字段保留、损坏 JSON 备份与恢复、未来版本只读保护、单调序号并发/乱序写入保护、只读目录保存失败保留原有效配置、恢复外观默认值保留其他配置段、`settings.json` 与 `repos.json` 互相隔离。
- **前端（+29 条）**：
  - `src/lib/settingsModel.test.ts`（5 条）：默认值、字体与字号合法性校验、防 CSS 注入字符过滤、非法配置归一化回退、字体栈与 CJK 回退解析。
  - `src/lib/theme.test.ts`（8 条）：三模式解析、`src/index.css` 明暗 Token 完整性与 `SEMANTIC_THEME_PALETTES` 同步校验、WCAG 2.1 AA（正文 `>= 4.5:1`、8 轨提交图 `>= 3.0:1`）对比度测试、DOM 同步、StrictMode 监听注册与清理、`layoutMetrics` 行高列宽缩放校验。
  - `src/stores/settingsStore.test.ts`（8 条）：WebView 重载后续接序号、加载与失败降级、保存失败后的 `retrySave` 与 `revertToPersisted`、连续快速修改合并（coalescing）、固定模式忽略 OS 变化、Rust 采集 OS 主题防固定模式切回 System 卡住、恢复默认、与 `uiStore` / `repoConfigStore` 状态隔离。
  - `src/features/conflict/editorTheme.test.ts`（2 条）：双主题语法高亮 WCAG AA 对比度验证、CodeMirror 6 `Compartment` 动态重配置保留未保存编辑/选区/冲突块状态/Undo & Redo 历史。
  - `src/lib/useVirtualRowLayout.test.ts`（3 条）覆盖提交行缩放、不同高度的 Hunk 与代码行、空列表及滚动起点。
  - `src/app/shortcuts.test.ts`（扩展至 6 条）：设置弹窗阻止后台操作、Windows/Linux `Ctrl+,` 与 macOS `Cmd+,` 匹配，以及输入框 / IME / 模态 / 右键菜单上下文保护。

---

## 15. 真实桌面验证步骤与结果

### 验证环境与方法

- 构建真实安装包：`pnpm tauri build --bundles deb` → 生成 `target/release/bundle/deb/Tine_0.1.0_amd64.deb`（9.71 MiB），解包至隔离临时目录运行 `/tmp/.../usr/bin/tine`。
- 运行环境：Linux x86_64、`xvfb-run -a -s "-screen 0 1360x860x24"`、`dbus-run-session`、`GTK_IM_MODULE=gtk-im-context-simple`、`WEBKIT_DISABLE_DMABUF_RENDERER=1`、`LIBGL_ALWAYS_SOFTWARE=1`，配合独立 `$XDG_CONFIG_HOME` 与临时 Git 仓库（测试后全部清理，不触碰用户真实配置与主仓库）。
- 全程截取并逐张肉眼检查实际桌面 PNG 截图；验证过程中发现并修复了 4 项真实问题后重新打包复测通过：
  1. **固定 Dark 模式启动后 `OS: Dark` 误判**：因 Rust `.setup()` 先调用 `window.set_theme(Some(Dark))` 导致 WebKitGTK `matchMedia` 反映覆盖值；修复为先读取未覆盖的 `window.theme()` 存入 `AppState`，切回 `System` 时放行原生事件，复测确认 Dark 启动显示 `OS: Light`，切回 `System` 即时恢复浅色。
  2. **SettingsDialog 切换分类高度跳动**：固定为 `h-[min(86vh,680px)]` 后 `Appearance` 与 `Code & Diff` 底部栏像素级静止。
  3. **侧边栏 `Git LFS` 标题截断与 `NOT INSTALLED` 双行折行**：固定 `Git LFS` 为 `shrink-0 whitespace-nowrap` 并将状态标签设为单行截断。
  4. **WelcomeScreen 按钮折行**：统一 `Repositories…` 与 `Settings… Ctrl+,` 为单行对齐按钮。

### 场景验收汇总（场景 A–H）

| 场景 | 验证内容 | 桌面实测结果 |
| --- | --- | --- |
| **场景 A** | 无 `settings.json` 首启、WelcomeScreen / 按钮 / `Ctrl+,` 打开、方向键导航、`Escape` 关闭与焦点恢复 | **通过**：首次启动不生成冗余文件，默认进入 `OS: Light`，快捷键与键盘导航正常 |
| **场景 B** | `System → Light → Dark → System`、5 次连续快切收敛、关闭重启恢复、`settings.json` 校验 | **通过**：快切最终收敛一致且无 `.tmp-*` 残留；重启准确恢复 Dark / Light；Dark → System 即时回到 `OS: Light` |
| **场景 C** | Light & Dark 双主题主要界面肉眼核验（Welcome、Settings、多仓库标签、提交图、Commit Detail、Local Changes、Unified/Split Diff、File History、Blame、3-Way 冲突编辑器、Submodule/Worktree/LFS/Proxy 弹窗） | **通过**：全部视图明暗层级清晰、文字/状态/边框可读性良好、无遗留深色硬编码块 |
| **场景 D** | UI 11–18px 与 Code 10–24px（含 MIN 11/10、DEFAULT 13/12、MAX 18/24）、`Noto Sans` / `JetBrains Mono` 预设、图轨道连线与 Diff 行号对齐、Reset Appearance Defaults | **通过**：MIN/MAX 下虚拟列表行高、SVG 连线、Diff 双列行号与 CJK 均无重叠裁切；Reset 后 `settings.json` 精准回到默认值 |
| **场景 E** | 双仓库打开、未提交草稿（`41/72`）、Split Diff 模式、切换主题与字号、检查 `repos.json` | **通过**：当前仓库、选中项、未提交草稿与视图模式全部保持，挂起仓库未唤醒，`repos.json` 未被写入任何全局主题字段 |
| **场景 F** | 隔离冲突仓库打开真实三方合并编辑器 → Dark 下在 Result CodeMirror 输入自定义行 → 通过顶栏 Settings 就地切换至 Light → `Ctrl+Z` Undo → `Ctrl+Shift+Z` Redo | **通过**：3 个 CodeMirror 编辑器就地重配置为浅色主题与语法高亮，自定义行、`● Unsaved`、活动冲突块与完整 Undo/Redo 历史全部保留 |
| **场景 G** | 缺失字段、损坏 JSON、未来版本（`version: 99`）、顶层与嵌套未知字段更新+重置、只读目录保存失败 | **通过**：损坏文件保留至 `settings.json.corrupt-*`；`version: 99` 只读禁用保存且原盘零修改；未知字段跨保存与重置原样保留；保存失败展示错误横幅并保护有效配置 |
| **场景 H** | 5,000 提交仓库加载、持续滚动、5 轮开关设置 + 10 次快速切换主题 + 调字号 | **通过**：全程流畅无卡顿、无线程增长、无多余 `git` 进程触发（详见第 16 节） |

---

## 16. 性能观察结果

基于隔离生成的 **5,000 提交**临时仓库（`git fast-import`），在 Linux x86_64 release DEB 二进制（`xvfb-run` 1360×860）下实测：

| 阶段 | 耗时 | 进程 RSS | 线程数 | 活跃子 `git` 进程 |
| --- | --- | --- | --- | --- |
| 5,000 提交仓库加载完成（基线） | 首屏 `first page 1ms` | `172,256 KiB`（~168.2 MiB） | `27` | `0` |
| 连续 15 轮大步长虚拟列表滚动 | `3.67 s` | `172,204 KiB`（`-52 KiB`） | `27` | `0` |
| 5 轮开关设置 + 10 次连续主题切换 + UI 字号调整（13→15px） | `4.74 s` | `172,704 KiB`（相对基线 `+448 KiB`） | `27` | `0` |

观察结论：主题切换与字号调节通过 CSS Variables 与细粒度 Zustand selector 驱动，不会重新打开仓库、不清空 TanStack Query 缓存、不重新执行 Git 图遍历或刷新后台挂起仓库，内存与线程数在高频交互后保持平稳。

---

## 17. 已知限制与未验证平台

1. **Windows / macOS 真机未实测**：本轮桌面验证仅在 Linux x86_64（WebKitGTK + Xvfb）完成。Windows 原子替换重试逻辑、两平台原生标题栏和 macOS `Cmd+,` 仍待真机验证。
2. **Linux 无头环境动态 OS Portal 主题切换**：Xvfb 会话内缺少真实桌面环境（GNOME/KDE）在线切换 `org.freedesktop.portal.Settings` `color-scheme` 的实时触发源，因此运行期外部 OS 主题热切换的监听链路通过 `theme.test.ts` 与 `settingsStore.test.ts` 自动化覆盖，而应用内 `Dark → System` 恢复真实 `OS: Light` 已在真实桌面实测验证。
3. **Git LFS**：初次交付验证了未安装时的降级界面。独立核验使用临时 PATH 中的 Git LFS 3.4.1 运行强制集成测试，未修改系统安装。
4. **字体可用性依赖本机安装**：预设字体（如 Inter、JetBrains Mono、Fira Code 等）不会联网下载；当用户机器未安装指定字体时，自动无报错回退至跨平台系统及 CJK 字体栈。

---

## 18. 后续扩展方式（快捷键、国际化、Git 设置等）

- **配置扩展**：`AppSettings`（Rust）与 `settings.json` 已保留顶层扩展字段；其中 `shortcuts` 分区已于 M3 Part 7 正式启用（与 `appearance` 共享单调序号并支持独立重置，详见 `docs/m3-part7-shortcuts-command-palette.md`），后续可继续按版本兼容策略增量新增 `language`、`git`、`diff`、`updates`、`diagnostics` 配置段。
- **分类注册表**：`src/features/settings/settingsRegistry.ts` 已于 M3 Part 7 启用 `shortcuts`（Keyboard Shortcuts），并为 `general`、`language`、`git`、`diff`、`updates`、`diagnostics` 保留强类型 `SettingsCategoryId` 与元数据条目；实现某分类后仅需将 `enabled` 设为 `true` 并在 `SettingsDialog` 中接入对应面板组件即可，无需改动设置中心框架。
- **国际化准备**：设置中心固定文案已集中至 `SETTINGS_COPY` 与注册表元数据，后续接入 i18n（如 `i18next`）时可直接替换为翻译键，并沿用本阶段语义 Token 与字号缩放体系，保障不同语言文本长度下的布局稳定。

## 19. 独立核验与回归记录

本次从交付提交 `59602f8` 开始，在 Linux x86_64 的独立 Xvfb 会话中运行重新构建、解包的 DEB。使用临时 XDG 配置目录、500 条线性提交的仓库及一个处于合并冲突状态的仓库。第 15、16 节为原交付阶段的桌面记录，本轮针对以下问题复测。

- **滚动位置**。把 `Change 455` 滚到首行，将 UI 字号从 13 调到 18，修复前首行变成 `Change 467`。修复后首行仍为 `Change 455`，滚动偏移从 1440px 调整为 1935px，重置后恢复 1440px，三次记录的锚点 OID 一致。五处虚拟列表共用该逻辑。混合行高 Diff 的行内偏移由自动化测试验证。
- **模态键盘保护**。在冲突结果末尾输入草稿，打开 Settings，点击标题附近空白处，再按 `Ctrl+S`。修复前草稿被写入工作树。修复后在窗口捕获阶段拦截后台保存、解决、搜索、冲突导航和刷新操作。实测 `Ctrl+S`、`Ctrl+Shift+S`、`F7`、`F5` 后文件与原始副本逐字节一致，Git 状态仍为 `UU`。关闭弹窗前后切换明暗主题、调至 24px 代码字号，草稿保留，撤销与重做有效。
- **保存一致性**。WebView 重载后从后端返回的 `lastClientSeq` 续接序号。写入或重置前比较文件与最近读取或保存的字节快照。在运行期将文件换成版本 99 后拖动滑块并立即关闭，主窗口仍显示保存失败提示，版本 99 文件原样保留。重启后界面只读，点击主题及滑块均未改变配置。此检查不提供跨进程文件锁。
- **测试计数**。首次并行运行时，已有的代理连接失败分类测试有一次断言失败。串行重跑和最终并行全量测试均通过，未改动代理实现及其测试。最终共 314 条 Rust 测试，计数排除了子进程重复报告的一条子模块用例。前端 28 个文件共 177 条测试通过。
