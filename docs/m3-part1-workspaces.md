# Tine M3 Part 1：多仓库工作区、独立状态与后台挂起

> 完成日期：2026-12-23<br>
> 基线：`d8b4ea6`（M2 验收完成）
> 范围：仅 M3 Part 1。每仓库代理、Worktree 管理、Submodule、LFS、主题系统、通用命令面板等留给后续阶段。

## 1. 本阶段交付范围

- 多仓库标签页：打开/关闭、中键关闭、指针拖拽排序、横向滚动、激活标签自动可见、右键菜单、仓库名称/分支/状态标识、同名仓库父目录区分。
- 每仓库独立工作区：Commit History、Local Changes、File History/Blame、Sidebar 折叠与滚动、Diff 模式、提交草稿、Amend 安全状态等按 `repoId` 隔离。
- 仓库生命周期：Active / Suspended / Closed；后台标签释放只读查询、Graph、File History、Blame、Diff 和文件监听资源，但不中止后台 Git 写操作。
- repos.json 持久化：最近仓库、收藏与分组、标签顺序/激活仓库、轻量导航快照、自动恢复开关；原子写入、迁移、损坏恢复。
- 快速切换器、快捷键、收藏分组管理、启动恢复。
- M1/M2 Git 操作与冲突编辑保护保持可用。

本阶段**没有**完成整个 M3：没有实现每仓库代理、Worktree 管理 UI、Submodule/LFS、完整主题/快捷键设置/i18n、更新器和正式发布安装包验证。

## 2. 架构总览

### 2.1 前端状态分层

| 层 | 载体 | 内容 |
| --- | --- | --- |
| 全局应用状态 | Zustand `uiStore` | 打开的仓库、激活仓库、每仓库 `workspaces` 快照、标签状态指标、每仓库错误、快速切换器/管理器开关 |
| 每仓库运行状态 | `uiStore.workspaces[repoId]` | 主视图、Graph scope/sort/search、选中提交、Graph 滚动/锚点、Changes 选择与滚动、提交草稿、Amend 快照、Diff 模式、Sidebar 展开/滚动、面板尺寸等 |
| 历史工作区 | `historyStore.entries[repoId]` | 当前/挂起的 File History & Blame 工作区；每个仓库一个 `workspace` 与可选的 `suspended` 快照 |
| 异步 Git 数据 | TanStack Query | 所有 key 都包含 `["repo", repoId, ...]`；后台挂起时按 scope 定向清除 |
| 轻量持久化 | `repos.json` | 见第 5 节。不保存运行时 `repoId`、Session ID、分页 cursor、Diff/Blame/文件内容、草稿或冲突编辑内容 |

切换标签时不会把整个 React 工作区隐藏挂载。App 只渲染当前激活仓库的 Sidebar、Commit Graph、Changes、Diff 或 File History/Blame 组件；每仓库状态保存在轻量 Zustand 快照中，重新激活时由组件重新挂载并恢复。

### 2.2 后端仓库上下文

`src-tauri/src/state.rs` 中的 `RepoContext` 包含：

- 稳定的 `repo_id` 与 canonical Git 目录；
- `GixRepoHandle`；
- 每仓库独立写锁 `tokio::sync::Mutex<()>`；
- `RepoLifecycle`（Active / Suspended / Closed）；
- 可选的 `RebaseRuntime`；
- 同步任务句柄；
- `closed` 标记，防止已关闭仓库被延迟命令重新使用。

`AppState` 统一管理 Graph Session、File History Session、取消任务注册表和 `ConfigStore`。Graph Session 按仓库替换，旧查询（搜索条件变化、StrictMode 重挂载）不会让 walker 线程无限累计；全局仍保留 LRU 上限。仓库关闭时清理所有归属该仓库的 session、监听器和任务。

### 2.3 仓库身份

`open_repo` 使用 `gix` 发现最近的 Git 仓库，并以 **canonical Git 目录** 作为当前运行时去重身份：

- 相对路径、绝对路径、仓库子目录、`.`/`..` 与符号链接等价的普通仓库，回到同一标签；
- 同一个 Git 仓库的 linked worktree 拥有不同的 worktree Git 目录，因此保持为不同标签；
- 同名但不同目录的仓库保持不同 `repo_id`；
- worktree 关闭后重新打开会得到新的运行时 `repo_id`，但持久化身份仍是稳定的仓库工作区路径（bare 仓库使用 Git 目录路径）。

### 2.4 Active / Suspended / Closed 生命周期

```text
         激活/切回                    切到其他标签
Active ───────────────► Suspended ───────────────► Active
  │                         │
  │ 关闭                    │ 关闭
  ▼                         ▼
Closed ◄─────────────────────
```

- **Active**：注册唯一文件监听器；`status`/`overview`/`rebaseState` 查询工作；Graph、Diff、History/Blame、冲突编辑与用户操作正常。
- **Suspended**：
  - 后端停止文件监听（全应用只保留一个 watcher），取消该仓库的只读任务，关闭 Graph Session 与 File History Session；
  - 前端取消该仓库所有进行中的 Query（AbortSignal → 后端任务取消），移除 Graph、Diff、FileHistory、Blame、HistoricalFile/Diff、CommitDetail、Conflict 等重查询缓存；
  - 保留 `openRepos` 元数据、标签指标、每仓库轻量工作区快照和历史导航快照；
  - 若后台正在执行 Fetch/Pull/Push、Commit/Amend、Rebase 或 Cherry-pick/Revert，**不中止写操作**；每仓库写锁与 Rebase 运行时会保留，Watcher 停止不影响这些任务。
- **Closed**：
  - 前端移除此仓库 Query Cache、工作区、历史快照、标签指标和错误，注销前端历史会话；
  - 后端移除 `RepoContext`、Graph/History Session、监听器、取消任务注册，关闭 Rebase 运行时；
  - 事件/异步结果通过“仓库仍打开”检查、`repoId` 归属检查、Query Key 隔离与延时结果校验，避免重新创建已关闭仓库的缓存。

### 2.5 文件监听与快速 A→B→A 切换

单活 watcher 由后端 `ActiveWatch` 管理：

- 前端每次激活仓库递增 `watch_seq`；后端只接受严格递增的序列，旧注册被丢弃；
- 替换 watcher 时先停止旧 watcher 并等待监控线程退出，再启动新仓库的 watcher；
- `repo://changed` 事件携带 `repoId` 和 `watchSeq`；前端同时校验激活仓库、序列号和监听器是否仍有效；
- 切回仓库时 `watch_repo` 完成注册后，前端主动 `refreshRepo` 一次（status、overview、refs/graph、diff、stashes、rebaseState 等按 Query Key 失效），补上后台期间外部 Git 的提交、分支、文件修改或冲突解决。

Suspended 仓库没有递归 watcher，因此不会每开一个标签就常驻一套文件监听器。

## 3. 每仓库工作区模型

### 3.1 Commit History

每个仓库独立保存：

- 当前 `activeView`；
- `graphScope`（All Refs / Current Branch）；
- `graphSort`（Commit Time / Topo Order）；
- `graphSearch`；
- 选中 Commit OID；
- Graph 滚动位置与首行锚点 OID；
- Commit Detail 中选中的变更文件路径；
- Diff 视图模式（Unified / Split）；
- `graphRevealOid`、`pendingCommitFile` 等一次性导航请求。

重新激活时优先恢复锚点提交，锚点不在已加载页时退化为保存的滚动位置。若提交已不存在，Commit Detail 的错误处理会清除选中提交并给出提示；不会向其他仓库显示该选择。

### 3.2 Local Changes

每个仓库独立保存：

- 选中的文件路径、所属 Staged/Unstaged/Untracked 分组；
- 文件列表滚动位置；
- Diff 模式；
- 提交信息草稿；
- Amend 开关以及启用时的 HEAD OID + 分支快照；
- 由 File History 返回时的待选文件路径。

普通提交草稿跨标签切换保留（仅内存，不落盘）。恢复时若文件已不在状态列表中，会选择最近可用文件并提示。Amend 在以下情况下安全关闭：

- 恢复/切回后刷新到的新 HEAD 与启用 Amend 时的 HEAD 不同；
- 当前分支不同；
- 状态刷新尚未完成时不会错误地复用旧 Amend 目标。

提交草稿保留，不会因 Amend 被关闭而清空。

行级选择、Discard 二次确认、过期 Patch 提示等与具体 Diff 快照绑定的状态保持为组件本地状态，不跨仓库/快照恢复。

### 3.3 File History / Blame

`historyStore` 按仓库维护两个快照：

- `workspace`：当前 File History / Blame 工作区；
- `suspended`：通过 Show Commit 暂时关闭、可 Return to File History 恢复的工作区。

保存内容为轻量导航：路径、起始提交、选中历史条目、Changes/File/Blame 子视图、Diff parent、Blame 目标/选项/Previous Revision trail、滚动位置和来源视图。以下内容不持久化、重新激活时重新建立：

- File History 分页 `sessionId` 与 cursor；
- 完整历史页、Blame 结果、历史文件内容、Diff 大对象；
- `forceLarge` 标记在挂起时清除，避免切回时无条件重新加载大文件；
- Blame notice/行级滚动请求等短生命周期状态。

切换仓库后后端 File History Session 关闭，前端释放对应 Query Cache；切回时 File History/Blame 组件根据轻量快照重新发起查询和新的分页会话。已关闭或失效的 cursor 不会被复用。

### 3.4 Sidebar 与面板

- Branches / Remotes / Remote branches / Stashes / Tags 的展开状态和侧栏滚动位置按仓库保存；
- File History 左侧面板宽度、折叠状态按仓库保存；
- 标签栏、提交图、Diff、File History 的滚动位置尽量恢复；
- 原提交、文件或分支不存在时：Local Changes 回退到可用文件并提示；Commit Detail 清理失效选择；File History 显示结构化加载错误并允许返回。

## 4. 快速切换器与快捷键

### 4.1 Ctrl+K / Cmd+K 快速切换器

数据来源按以下顺序合并去重：

1. 已打开仓库；
2. 收藏仓库；
3. 最近仓库。

支持：

- 按名称、完整路径、父目录、分组名进行不区分大小写的关键词匹配；
- 同名仓库始终显示完整路径区分；
- 当前仓库标记 `Current`，已打开仓库标记 `Open`，收藏显示分组；
- 上下方向键、Home/End、Enter、Esc；
- 无结果提示；
- 打开已打开仓库时激活标签；打开最近/收藏仓库时调用常规打开流程。

输入框、CodeMirror 编辑器、模态对话框或右键菜单获得焦点时，不使用全局快捷键，避免覆盖编辑器和冲突解决流程。快速切换器自身输入框负责方向键/Enter/Esc，因此全局处理会跳过它。

### 4.2 快捷键

| 快捷键 | 动作 |
| --- | --- |
| `Ctrl+Tab` / `Cmd+Tab` 逻辑 | 下一个仓库标签 |
| `Ctrl+Shift+Tab` / `Cmd+Shift+Tab` | 上一个仓库标签 |
| `Ctrl+W` / `Cmd+W` | 关闭当前仓库（有未保存冲突编辑时确认） |
| `Ctrl+1` … `Ctrl+9` / `Cmd+1` … `Cmd+9` | 切换到对应标签 |
| `Ctrl+K` / `Cmd+K` | 快速仓库切换器 |
| `Ctrl+O` / `Cmd+O` | 打开仓库选择器 |
| `F5` | 刷新当前仓库 |

可编辑元素、打开的对话框、右键菜单和 IME 组合状态会阻止全局快捷键。Linux WebKit 对 `Shift+Tab` 可能报告 `ISO_Left_Tab`，实现同时接受 `key === "Tab"`、`key === "ISO_Left_Tab"` 和 `code === "Tab"`。

本阶段未实现完整快捷键设置中心与上下文自定义。

## 5. 配置存储（repos.json）

### 5.1 位置

使用 Tauri `app_config_dir()`；Linux 实测为：

```text
$XDG_CONFIG_HOME/io.github.ghost0211.tine/repos.json
```

应用不保存 Git 凭据、Token、SSH 私钥；不保存完整 Diff、Blame、文件内容、未保存冲突内容、运行中的 Git 命令或危险确认状态。

### 5.2 数据格式（版本 1）

```json
{
  "version": 1,
  "recent": [
    { "path": "/repos/alpha", "name": "alpha", "lastOpenedAt": 1797990000000 }
  ],
  "favorites": [
    { "path": "/repos/alpha", "name": "alpha", "groupId": "work" }
  ],
  "groups": [
    { "id": "work", "name": "Work" }
  ],
  "openTabs": ["/repos/alpha", "/repos/beta"],
  "activeTabPath": "/repos/alpha",
  "restoreWorkspace": true,
  "workspaces": {
    "/repos/alpha": {
      "activeView": "graph",
      "selectedCommitOid": "…",
      "graphScope": "allRefs",
      "graphSort": "commitTime",
      "graphSearch": "fix",
      "diffViewMode": "split",
      "changesSelection": {
        "section": "unstaged",
        "path": "src/main.rs",
        "origPath": null
      },
      "changesScrollTop": 120,
      "graphScrollTop": 340,
      "graphAnchorOid": "…",
      "commitDetailSelectedPath": "src/main.rs",
      "sidebarExpanded": { "branches": false },
      "sidebarScrollTop": 20,
      "historyPanelWidth": 252,
      "historyPanelCollapsed": false,
      "history": {
        "displayPath": "src/main.rs",
        "historyPath": "src/main.rs",
        "startKind": "commit",
        "startOid": "…",
        "activeTab": "blame",
        "selectedEntryOid": "…",
        "selectedEntryPath": "src/main.rs",
        "historyScrollTop": 88,
        "blameTargetMode": "commit",
        "blameTargetOid": "…",
        "blameTargetPath": "src/main.rs",
        "blameOptionsIgnoreWhitespace": true,
        "blameOptionsDetectMoved": false,
        "blameOptionsDetectCopied": false,
        "blameScrollTop": 30,
        "blameTrail": [
          {
            "targetMode": "worktree",
            "targetPath": "src/main.rs",
            "selectedLine": 4,
            "scrollTop": 12,
            "label": "Working tree"
          }
        ]
      },
      "suspendedHistory": null
    }
  },
  "repoSettings": {
    "/repos/alpha": { "proxy": { "future": "reserved for M3 Part 2" } }
  }
}
```

`repoSettings.proxy` 仅作为 M3 Part 2 的扩展位保留，本阶段不读取、不注入、不提供代理 UI。

### 5.3 原子写入与串行化

- 后端 `ConfigStore` 用互斥锁串行化所有写入；
- 写入同一目录的临时文件 `.repos.json.tmp-<pid>-<counter>`，`write_all` + `sync_all` 后原子 `rename` 到 `repos.json`；
- Unix 额外对配置目录 `fsync`；Windows 使用标准库原子替换语义；
- 前端对高频状态变化使用 350ms 防抖 + single-flight 保存；保存期间的新变化合并到下一次；避免旧请求覆盖新状态；
- 保存失败会保留本地状态并在通知中说明，下一次变化可重试。

### 5.4 损坏恢复、迁移与降级

- 配置内容损坏时，将原文件备份为 `repos.json.corrupt-<timestamp>-<counter>`，记录后端 warning，使用默认配置并向前端返回 notice；
- 不会静默丢弃可恢复文件；损坏备份不随新配置保存被删除；
- 配置版本缺失或小于 1 时迁移：
  - `recent` 数组中的字符串转换为对象；
  - `favorites` 字符串转换为对象；
  - `openTabs` 对象 `{path}` 转换为字符串；
  - 缺失 `version` 写入当前版本；
- 遇到未来版本（`version > 1`）、读取失败或无法备份的损坏文件时，保留原文件，提示用户并停用本次会话的自动保存；
- 失效路径保留在最近/收藏列表中，管理器显示 `Unavailable`；打开时返回可读错误，不阻塞其他仓库；
- 同一路径去重、空名称补全、非法 OID/枚举/滚动值在前后端都做限幅和丢弃。

### 5.5 localStorage 迁移

首次启动读取旧 key：

```text
tine:recent-repos:v1
```

将其传入 `load_repo_config(legacyRecentPaths)`；后端将路径规范化、去重、补 `name`，合并到 `recent`。只有在 repos.json 第一次成功保存后，前端才删除旧 localStorage key；保存失败时保留迁移来源，避免丢失。

### 5.6 启动恢复

- 读取配置后先恢复上次激活仓库，再按 `openTabs` 顺序恢复其他标签；
- 打开仓库只做本地 `open_repo`，不自动 Fetch、不自动执行任何 Git 写操作；
- 无效路径跳过并保留在最近仓库中，不阻塞其他有效仓库；
- 恢复标签顺序与激活仓库；随后按每仓库轻量快照恢复导航状态；
- 活动仓库优先渲染，后台仓库不挂载大型组件、不启动 watcher、不启动 Graph/History 查询；
- `restoreWorkspace=false` 时不自动打开标签，欢迎页可手动打开或从最近/收藏打开；
- 重启后不恢复提交草稿、Amend 开关、行级选择、Discard 确认、冲突编辑内容或分页 session/cursor。

## 6. Git 写操作、冲突保护与关闭策略

### 6.1 每仓库写锁与后台任务

- 保持每仓库独立写锁；A 仓库的长任务不会阻塞 B 仓库。
- 切换标签不会取消 Fetch/Pull/Push、Commit/Amend、Rebase、Cherry-pick/Revert、Stash 等写操作。
- 长任务绑定原 `repoId`；进度/错误/结果回调会检查该仓库是否仍打开；后台仓库的进度写入该仓库标签指标和每仓库错误，不会显示到前台仓库。
- 后台完成后续刷新：前台仓库立即刷新；后台仓库标记 `pendingRefresh`，切回时由 watcher 注册和主动 refresh 补刷，并可在标签提示中显示结果。

### 6.2 关闭标签

- 关闭非当前标签不改变当前仓库、当前选中提交/文件、草稿或滚动状态。
- 关闭当前标签优先激活右侧相邻标签，没有右侧时激活左侧；关闭最后一个标签返回欢迎页。
- 关闭前检查目标仓库未保存冲突编辑；批量关闭（Close Others / Close Tabs to the Right）会先检查所有受影响仓库，用户取消时一个标签都不会关闭。
- 关闭仓库时，后端先尝试取得全部目标仓库的写锁。任一写锁繁忙时保留整批标签。退出应用前等待当前配置保存完成，补写最后的状态，再检查所有仓库的 Git 写任务。
  - 有正在执行的写任务（Fetch、Commit、Rebase 执行、等待 Rebase 编辑器输入等）时拒绝关闭，返回 `lockBusy` 和可读说明；标签保留，不中止操作；
  - 已暂停、可从磁盘恢复的 Git 操作（如 Rebase 冲突暂停）不持有 Tine 写锁，可以安全关闭标签；后端只关闭 Tine Rebase 运行时，不执行 reset/clean/stash/abort；
  - 关闭失败时编辑器不卸载，未保存内容仍保留。
- 关闭成功后清理 Query Cache、Session、监听器、每仓库运行时状态和错误。

### 6.3 未保存冲突编辑

保留并扩展 `conflictGuard`：

- 切换仓库、关闭标签、关闭其他/右侧标签、打开另一个仓库、退出应用、打开仓库失败/取消、用户取消确认都经过保护；
- 批量关闭前一次性检查全部相关仓库；
- 失败/取消时冲突编辑器和 dirty 标记仍保留；
- 支持批量确认弹窗列出所有受影响文件；
- 退出应用时先检查所有 dirty 仓库，确认后刷新/落盘配置再销毁窗口。

## 7. 性能与资源设计

- App 只渲染激活仓库的 React 工作区；后台标签不挂载 Graph/Diff/CodeMirror。
- TanStack Query 所有仓库数据使用包含 `repoId` 的 key；切换时只清理非激活仓库的重查询 scope，不清空全局 Query Cache。
- 挂起时取消只读 Query（AbortSignal），清理 Graph/File History/Blame/Diff 缓存；Graph Session 每仓库保留最新一个，按创建顺序淘汰，全局上限 8；File History 全局上限 16 且挂起即关闭。
- 单活 watcher：不随标签数量叠加递归监听器；旧 watcher 停止并 join 后才启动新 watcher；事件带 `watchSeq` 拒绝旧事件。
- 每次切回主动补刷一次；后台不轮询、不持续刷新。
- 持久化只包含轻量导航数据，不复制大型 Git 响应；前端保存防抖 + 串行。

## 8. 测试

### 8.1 Rust

新增/扩展测试覆盖：

- 多仓库打开、关闭、身份隔离；
- 同一仓库重复打开、子目录/别名去重；
- 同名不同仓库、linked worktree 身份区分；
- 每仓库写锁隔离、写任务期间拒绝关闭；
- 关闭后 Graph/History Session、任务注册、延迟命令清理；
- Active→Suspended→Active 只读资源释放、后台写锁保留；
- 暂停的 on-disk Merge 操作在关闭/重开后保持原状态；
- 配置读写、原子替换、损坏备份、未来版本、迁移、缺失路径、Unicode/空格/特殊路径、Windows 风格路径保留、预留代理字段；
- 文件监听 scopes、旧 watcher 停止、watch sequence 拒绝旧注册。

本次最终 Linux 工作区测试为 **207 项通过**（默认 Git 配置与 `core.autocrlf=true` 各跑一遍，均 207/207）；原基线为 186 项，本阶段新增 21 项 Rust 测试。远程 Windows CI 未在本阶段本地执行，Windows 测试数量需以实际 CI 运行为准。

### 8.2 前端 Vitest

本次最终前端 Vitest 为 **18 个测试文件、117 项通过**（原基线 78 项，本阶段新增 39 项）。新增覆盖：

- 每仓库工作区隔离与恢复、关闭标签激活目标、非激活关闭不影响选择、标签排序；
- 提交草稿隔离、HEAD/分支变化后 Amend 安全关闭；
- Changes 选择回退与提示；
- 批量未保存冲突保护与取消；
- 快速切换器搜索排序、同名路径、键盘索引；
- 最近仓库去重/排序、收藏与分组增删改移、持久化序列化/迁移/非法数据降级；
- File History/Blame 工作区快照序列化、恢复、失效降级；
- 已关闭仓库延迟 patch/会话被忽略；
- 挂起只清理非激活仓库查询；
- 快捷键匹配、输入法/输入框/模态/快速切换器抑制。

### 8.3 真实桌面验证

在 Linux x86_64 + Xvfb 1360×860（并缩放到 960×640）运行 Tauri 调试窗口，使用 XTest 发送鼠标/键盘事件，使用真实临时 Git 仓库执行以下场景：

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | A 选择提交/文件/搜索/Split，切到 B 再回 A | A 的提交、文件、`alpha` 搜索和 Split 恢复 |
| 2 | A/B 分别编写提交草稿并切换 | 两份草稿独立恢复 |
| 3 | A 打开 File History + Blame，切 B 返回 | 恢复 `notes.md`、历史条目、Blame 子视图与 `-w` 选项 |
| 4 | B 后台外部提交 + 创建未跟踪文件，切回 B | 状态自动刷新，草稿保留，标签显示未提交标识 |
| 5 | 冲突编辑器未保存，切换/关闭标签 | 出现确认；取消后编辑内容保留 |
| 6 | Rebase 冲突暂停，切到 B 再回 A，解决两次冲突并继续 | Rebase 最终完成，历史为 `seed → two → one` |
| 7 | 关闭非激活标签 | 当前仓库、草稿和刷新状态保持不变 |
| 8 | Ctrl+K 搜索同名仓库，方向键 + Enter | 两个同名仓库通过 `team1`/`team2` 父目录区分并正确打开 |
| 9 | 重启应用 | 恢复标签顺序/激活仓库、选中提交、文件、搜索、收藏 `Personal` 分组 |
| 10 | 快速连续切换 A/B/C 多次 | 最终仓库无串仓、无残留 loading；状态使用该仓库自己的搜索/选择 |

另实测指针拖拽重排与中键关闭：标签顺序和 repos.json `openTabs` 同步更新，关闭非激活标签不改变激活仓库。实际操作中 `Ctrl+Tab`、`Ctrl+Shift+Tab`（Linux WebKit 报告 `ISO_Left_Tab`）、`Ctrl+K`、`Ctrl+W`、`Ctrl+1` 均被验证；`Ctrl+O` 的本地文件选择器未在 Xvfb 中完成端到端点击。macOS `Cmd` 修饰键和 Windows 桌面未实测。

### 8.4 资源占用实测

环境：Linux x86_64，Tauri debug binary（Vite dev + HMR），Xvfb 1360×860，10 个真实临时仓库（每个 5 个提交／5 行提交图），单次运行。数据来自 `/proc/<pid>/status`、`/proc/<pid>/task` 和 `ps`，不是生产安装包数据。

| 状态 | Tine 进程 RSS | WebKitWebProcess RSS | WebKitNetworkProcess RSS | Tine 线程 | watcher / walker 线程 | 采样到的 Git 子进程 |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| 1 个标签基线 | 202.9 MiB | 429.7 MiB | 57.5 MiB | 44 | 1 / 1 | 0 |
| 10 个标签、空闲 | 203.3 MiB | 439.1 MiB | 61.0 MiB | 44 | 1 / 1 | 0 |
| 连续 50 次切换期间峰值 | 205.1 MiB | WebView 两进程合计峰值 648.8 MiB | — | 44 | 1 / 最多 2 瞬时 | 0 |
| 50 次切换结束、稳定 3s | 205.0 MiB | 490.0 MiB | 57.2 MiB | 43 | 1 / 1 | 0 |
| 关闭全部 10 个标签后 4s | 204.9 MiB | 494.3 MiB | 57.2 MiB | 40 | 0 / 0 | 0 |

Release 构建补充（同一台机器、`pnpm tauri build --bundles deb` 后的 `Tauri 0.1.0` release 二进制、无 Vite dev server）：10 个标签空闲时 Tine RSS 约 187.1 MiB、WebKitWebProcess 392.0 MiB、WebKitNetworkProcess 48.6 MiB；50 次切换期间 Tine 峰值 189.0 MiB、WebView 两进程合计峰值 551.1 MiB；关闭全部标签后 Tine 188.9 MiB，watcher/walker 均为 0，剩余 WebView 合计约 499.6 MiB。生产包仍高于技术方案的 150MB 常驻目标，但比 debug+dev server 更低；该数据仍是单次短时测量，不作为长期泄漏结论。

结论与限制：

- 打开 10 个标签相比 1 个标签的 Tine 进程 RSS 基本不变；增加的主要是 WebView 缓存（本次约 +9–10 MiB idle）。后台标签不启动 watcher/walker。
- 50 次切换期间 watcher 始终只有 1 个；Graph walker 最多 2 个瞬时线程，稳定后 1 个；无长期 Git 子进程。
- 关闭全部标签后 watcher/walker 为 0，标签与 Query Cache 清空；Rust/WebKit allocator 与 WebView 堆不会立即把 RSS 归还 OS，因此关闭后 RSS 仍高于初始值。本次没有做生产包、长时间内存泄漏曲线或浏览器 devtools 前端堆细分测量，不能据此声称达到技术方案的 150MB 常驻内存目标。
- 资源数字随机器、WebKit 版本、debug/release 与前端 dev server 变化，本次数据仅代表上述环境。

## 9. 已知限制与后续工作

- 本阶段没有 Pin/锁定标签；未提供完整快捷键设置中心（固定快捷键已实现）。
- 未实现 Worktree 管理 UI；仅正确识别 linked worktree 的独立身份。Submodule / LFS / 每仓库代理 / 自动更新 / i18n / 主题系统未实现。
- Windows/macOS 桌面未实测；快捷键 `Cmd` 路径仅由代码分支覆盖；`Ctrl+O` 的系统文件选择器在 Xvfb 下未做端到端自动化。
- 标签栏使用指针拖拽实现，未提供键盘拖拽排序；关闭按钮/批量关闭与未保存冲突保护的组合以单测和部分桌面场景覆盖。
- 后台仓库标签指标在挂起期间可能保留最后一次已知状态；外部 Git 在挂起期间的修改不会触发后台刷新，切回时补刷。这是单活 watcher 的资源换新代价。
- 恢复历史/Graph 导航时，如果旧提交、文件或分支已不存在，会安全降级并显示错误/提示，但不会无限加载历史来定位一个很深的旧锚点。
- 提交草稿跨标签保留但不落盘；重启恢复不包括草稿、冲突编辑或 Amend 开关。
- WebKit 远程调试未用于自动化；桌面验证使用 XTest 鼠标/键盘和截图，某些点击坐标需要按窗口状态调整。
- 暂无每仓库代理扩展 UI；`repoSettings.proxy` 已在配置模型中保留但不会生效。

## 10. 2026-12-23 独立复验

在 Linux Xvfb 中用 Tauri 调试程序加载前端构建产物。以隔离的 XDG 目录和真实临时仓库执行 9 组场景。通过 WebView DOM 事件操作界面，过期请求与退出检查直接调用 Tauri IPC。复验用的临时脚本未加入项目。

| 场景 | 复现步骤和结果 |
| --- | --- |
| 快速切换 | Ctrl+K 搜索第七个仓库并回车，在 Local Changes 填写草稿，关闭另一个标签，草稿仍在。 |
| 恢复配置 | 在新进程中加载上次的配置，路径映射到等价的临时仓库。活动标签和视图恢复，草稿未写入配置。 |
| 未来版本 | 加载版本 99 的配置，界面显示提示，等待超过防抖间隔后原文件保持不变。 |
| 后台提交 | 用延迟两秒的 pre-commit 钩子提交，切走再切回并输入下一份草稿。提交完成后草稿保留。写入期间批量关闭和退出检查均拒绝执行。 |
| 图表分页 | 在 361 个提交的仓库筛选标题，清空筛选后滚动到底。重新创建分页会话，可读到根提交。 |
| Amend | 外部 Git 切换到指向同一提交的另一分支，再提交旧 Amend 请求。写锁内校验分支和 HEAD，返回 staleSnapshot。 |
| Rebase 冲突 | 接受一侧后切换标签，取消离开并核对编辑内容，标记解决，再切走并返回继续 Rebase。最终工作区干净。 |
| 文件历史 | 打开历史 Blame，切换标签后返回，恢复该文件的 Blame 内容。 |
| 资源回收 | 两个仓库的提交草稿互相隔离，切回后识别外部修改。10 个标签连续切换 50 次再全部关闭，配置中的标签列表为空。 |

最后一组以约 200 ms 的间隔采样 59 次，Tine 主进程 RSS 从约 177.5 MiB 到峰值 181.1 MiB，关闭后约 179.1 MiB。末次采样未见工作区监听线程、提交图遍历线程或直接 Git 子进程。RSS 未包含 WebKit 子进程，采样可能遗漏短任务。这些数据只用于检查本次切换和关闭行为。
