# Tine — 跨平台 Git 图形化客户端技术方案

> 仓库：`https://github.com/ghost0211/Tine.git`  
> 定位：面向现代开发者、对标 Fork 交互体验的高性能开源桌面 Git 客户端。

---

## 1. 概述与核心结论

### 1.1 技术选型定案

| 维度 | 最终选型 | 关键理由 |
|---|---|---|
| 应用名称 | **Tine**（叉子的齿，呼应 Fork，短且易记） | 图标可抽象为三叉分支；发布前需自行检索商标、crates.io、npm、winget 与域名占用 |
| 开源协议 | **MIT** | 宽松简洁，降低社区参与与企业内网使用门槛 |
| 桌面框架 | **Tauri 2** + Rust 后端 + WebView 前端 | 包体小、内存低、Rust 适合 Git 重活，前端适合提交图与 Diff 复杂 UI |
| Git 引擎 | **混合方案：`gix`（gitoxide） + 系统 `git` CLI** | 纯 Rust 无 C 依赖、`ThreadSafeRepository` 并发友好；写操作与复杂语义全部走 CLI 保证与终端 100% 一致 |
| 前端技术栈 | React 19 + TypeScript + Vite + Tailwind + Radix/shadcn | 生态成熟；状态分层采用 Zustand + TanStack Query + TanStack Virtual |
| Diff 与合并视图 | 虚拟化自研 Diff 视图（只读 + 行级暂存） + CodeMirror 6（三方冲突编辑） | 避免在只读行级暂存场景引入 Monaco 导致包体与定制成本暴涨 |
| 配置与日志 | JSON 原子写配置 + `tracing` 滚动日志 + 内置 Command Log | 前期无数据库迁移负担；内置命令日志大幅降低排查成本 |

### 1.2 项目定位与差异化

动手前建议持续关注现有免费/开源方案（如 SourceGit、GitButler、Lazygit、Git Extensions）。Tine 的立项价值不在于“简单复刻一个免费版 Fork”，而是聚焦：

1. **极致响应与轻量化**：依托 Rust + `gix` + 虚拟化渲染，在 10 万级提交的大仓库中保持首屏秒开与低内存占用。
2. **核心工作流体验打磨**：行/块级精准暂存、可视化交互式 Rebase、三方冲突解决、清晰直观的提交图。
3. **贴合实际企业环境**：支持每仓库独立代理配置（适配公司内网 TFS / NTLM 本地代理等场景）、原生复用系统凭据与 SSH/GPG 配置、透明可查的 Git 命令日志。

### 1.3 v1.0 范围边界（Scope & Non-Goals）

- **v1.0 聚焦（In-Scope）**：本地与常规远程 Git 工作流全覆盖（提交图、状态/暂存/行级暂存、Diff、分支/标签/Stash、Fetch/Pull/Push、Merge、交互式 Rebase、Cherry-pick、Revert、三方冲突解决、Blame/文件历史、Submodule、Worktree、多标签多仓库、每仓库代理）。
- **v1.0 明确不做（Non-Goals）**：
  - 不做完整代码编辑器 / IDE（仅在三方冲突解决与提交信息编辑处提供必要编辑能力）。
  - 不内置 GitHub/GitLab/Azure DevOps PR 评审流（可后续以可选插件或 v2 考虑）。
  - 不内嵌完整 Git 发行版（依赖用户系统安装的 Git，但提供启动检测与自定义可执行文件路径）。
  - 不自行保存明文密码、HTTPS Token 或 SSH 私钥（全部委托系统 Credential Helper / SSH Agent）。

### 1.4 目标平台与环境要求

- **目标平台优先级**：Windows（MSI / NSIS 安装包，优先）→ Linux（AppImage / deb）→ macOS（dmg）。
- **Git 版本要求**：系统 `git >= 2.30`（依赖 `--porcelain=v2`、`switch`/`restore`、`--rebase-merges` 等特性）。
- **Git 路径发现与引导**：启动时按 `用户自定义路径 > 系统 PATH > Windows 常见安装路径（Git for Windows）` 探测并校验 `git --version`；未找到或版本过低时给出清晰引导，允许手动指定 `git.exe`（兼容便携版 Git）。

---

## 2. 技术选型对比与关键决策

### 2.1 桌面框架对比

| 方案 | 优点 | 缺点 |
|---|---|---|
| **Tauri 2 + Rust + React（采用）** | 安装包小、内存占用低；Rust 适合 Git 底层遍历、并发与算法；前端生态最成熟 | Windows 依赖 WebView2（Win10/11 已普遍预装）；需同时维护 Rust 与 TS |
| Electron + Node | 前端开发快、跨平台渲染高度一致 | 包体与常驻内存大；Git 重计算仍需 native 模块或子进程 |
| .NET + Avalonia | 原生渲染、SourceGit 已验证可行 | 提交图、语法高亮 Diff、三方合并等复杂 UI 组件生态弱于 Web |
| Qt / C++ | 性能上限最高 | 开发与维护成本高、招人与社区贡献门槛高 |

### 2.2 读引擎选型：为什么选 `gix` 而非 `git2`（libgit2）

原方案将 `git2` 与 `gix` 并列待选，现明确定案为 **`gix` + 系统 `git` CLI**，原因如下：

1. **零 C 依赖与跨平台构建干净**：`git2` 绑定 libgit2，在 Windows/Linux/macOS 上经常遇到 OpenSSL、libssh2、zlib 静态链接与交叉编译问题；`gix` 为纯 Rust 实现，`cargo build` 一步到位。
2. **并发模型契合 Tauri**：`git2::Repository` 非 `Sync`，在异步多命令并发场景下需要频繁重开或单线程代理；`gix::ThreadSafeRepository` 可在应用状态中安全共享，按请求廉价 `to_thread_local()`，天然适配多线程读。
3. **提交图遍历极快**：`gix` 原生支持读取 `.git/objects/info/commit-graph` 与 packfile 索引，10 万级提交的图遍历性能极佳。
4. **避免在 `status` 上踩库实现的语义坑**：无论是 `libgit2` 还是 `gix`，在 `.gitattributes`（smudge/clean filter、CRLF/autocrlf）、`fsmonitor`、`sparse-checkout`、`worktree`、子模块脏状态等边界语义上都极易与系统 `git` 产生偏差。因此 **`status` 与写操作统一走 `git` CLI**，只把 `gix` 用在它最稳且收益最大的只读对象层（commit graph、refs、tree/blob、冲突 stage 读取）。

### 2.3 Diff 与合并视图组件决策

- **只读 Diff + 行/块级暂存**：采用 **TanStack Virtual + 自研结构化 Diff 视图 + 异步语法高亮（Shiki 或 Lezer/Tree-sitter）**。
  - 理由：Fork 的行级暂存需要在每行左侧放选中态、按选区实时高亮、在 Hunk 顶部挂 `Stage Hunk / Discard Hunk / Stage Selected Lines` 操作栏，且要支持 Unified / Side-by-Side 切换和大仓库高频切换文件零卡顿。基于结构化 `Hunk/DiffLine` 渲染，交互可控、内存极低、无编辑器实例化开销。
- **三方冲突合并编辑器**：采用 **CodeMirror 6**，提供结果栏的真实编辑、撤销/重做、搜索替换与语法高亮。

---

## 3. 系统总体架构

### 3.1 分层架构图

```mermaid
flowchart TD
    UI["前端 React 19 + TS<br/>提交图 / Diff & 行级暂存 / 分支树 / Rebase / 三方合并"]
        -->|"Tauri IPC (invoke / Channel / Event)"| CMD["src-tauri: Commands 层（薄适配、参数校验、权限边界）"]
    CMD --> REG["RepoRegistry（多仓库实例管理）"]
    REG --> SVC["Service 层<br/>Graph / Status / Diff / Commit / Branch / Rebase / Conflict / Remote"]
    SVC --> Q["Per-Repo 并发控制<br/>写队列（串行） / 读任务（并发+可取消）"]
    Q --> GIX["tine-git::read (gix)<br/>commit-graph / refs / tree / blob / stage 1-3"]
    Q --> CLI["tine-git::cli (系统 git CLI)<br/>status / diff / 全部写操作 / remote"]
    SVC --> WATCH["File Watcher (notify)<br/>分层监听 .git 与工作区，去抖后按粒度推送事件"]
    CLI --> CRED["系统凭据 & 认证<br/>Credential Helper / GCM / SSH Agent / GPG"]
    CLI --> PROXY["每仓库代理注入<br/>-c http.proxy=... / 环境变量"]
    SVC --> CFG["本地配置 & 日志<br/>JSON 原子写 / tracing / Command Log"]
```

### 3.2 混合 Git 引擎职责矩阵

| 操作分类 | 具体功能 | 实现方式 | 说明 |
|---|---|---|---|
| **对象与图谱读** | 打开仓库、校验 `.git`、解析 worktree 布局 | `gix` | 快速识别普通仓库、bare 仓库、linked worktree |
| **对象与图谱读** | 提交图分页遍历（topo/date）、提交详情 | `gix`（优先） / CLI（`--follow` 等复杂过滤回退） | 结合 `commit-graph` 达成 100k 提交首屏 < 1s |
| **对象与图谱读** | 分支/标签/HEAD/Remote 引用列表 | `gix` | 无进程开销，配合 watcher 秒级更新 |
| **对象与图谱读** | 历史文件内容、冲突 stage 1/2/3 blob | `gix` | 直接按 Oid 读取，省去多次 `git show` 子进程 |
| **工作区状态读** | 工作区与暂存区文件状态、冲突类型 | `git status --porcelain=v2 -z -uall --branch` | 100% 匹配终端行为（含 filters/LFS/submodule/sparse） |
| **差异与追溯读** | 文件变更列表与统一 Diff | `git diff --raw -z` + 按文件懒加载 `git diff -U3` | 避免一次性生成整个 commit 的超大 patch |
| **差异与追溯读** | Blame / 文件历史 | `git blame --porcelain` / `git log --follow` | 路径重命名追踪由原生 Git 保证准确 |
| **写操作** | Stage/Unstage/Discard、行级暂存 | `git add` / `git restore` / `git apply --cached` | 完整尊重 hooks、clean/smudge filters、行尾配置 |
| **写操作** | Commit、Amend、Branch、Tag、Stash | `git commit` / `branch` / `switch` / `tag` / `stash` | 自动支持用户 GPG/SSH 签名与 commit hooks |
| **复杂历史与网络** | Merge、交互式 Rebase、Cherry-pick、Revert、Fetch/Pull/Push | 系统 `git` CLI | 支持 `GIT_SEQUENCE_EDITOR`、`--progress` 与凭据助手 |
| **仓库扩展管理** | Submodule、Worktree、LFS 状态 | 系统 `git` CLI | 复用用户环境中的 `git-lfs` 等扩展 |

### 3.3 CLI 统一封装规范（`tine-git::cli`）

所有系统 `git` 子进程必须通过唯一的 `GitCommandRunner` 执行，严禁在业务层直接拼装 `std::process::Command`：

1. **标准环境变量**：
   - `LC_ALL=C` / `LANG=C`：强制英文输出，保证解析稳定。
   - `GIT_TERMINAL_PROMPT=0`：禁止 Git 在后台阻塞等待交互式密码输入（交互式认证交由 Credential Helper 弹窗或明确报错）。
   - `GIT_OPTIONAL_LOCKS=0`：**所有只读命令（`status`/`diff`/`log`/`blame` 等）必带**，防止后台自动刷新抢占 `.git/index.lock` 导致用户在终端或前台写操作失败。
2. **标准全局参数**：
   - `-c core.quotepath=false`：禁止将中文/非 ASCII 文件名转义为八进制。
   - 机读输出统一使用 `--porcelain=v2 -z`、`--raw -z`、`--numstat -z` 等 NUL 分隔格式，彻底规避文件名含空格、换行、引号的解析漏洞。
3. **参数注入防护**：
   - 任何来自前端的分支名、路径、引用名传给 CLI 时，必须在适当位置插入 `--` 分隔符，且对可能被识别为 flag（以 `-` 开头）的引用名做严格校验（或使用 `--end-of-options`）。
4. **Windows 无黑框**：
   - 在 Windows 平台创建子进程时设置 `CREATE_NO_WINDOW`（`0x08000000`），避免后台刷 status 时弹出控制台窗口。
5. **超时、取消与进程树清理**：
   - 每个命令绑定 `CancellationToken` 与 `task_id`；只读命令设置合理默认超时，网络命令不设短超时但支持用户随时取消。
   - 取消时终止整个进程树（Linux/macOS 使用进程组 `killpg`，Windows 使用 Job Object），防止残留 `ssh` / `git-remote-https` / hook 僵尸进程。
6. **流式进度解析**：
   - 对 `fetch`/`pull`/`push`/`clone` 附加 `--progress`，逐块读取 `stderr` 中以 `\r` 或 `\n` 分隔的进度行，解析阶段（`Counting/Compressing/Receiving/Resolving objects`）与百分比实时推送前端。

### 3.4 并发模型与锁策略

每个已打开的仓库在后端由 `RepoContext` 托管，包含：

- **写操作串行队列（Per-Repo Write Mutex）**：同一仓库同一时刻仅允许一个写操作（如 `commit`、`stage`、`rebase`、`pull`）执行，防止内部并发触发 `.git/index.lock` 冲突；不同仓库之间完全并行。
- **读操作并发 + 版本去抖（Read Concurrency & Generation）**：
  - `status`、`diff`、`graph` 可并发执行；
  - 对同类型高频只读请求维护递增的 `generation`（或 `AbortHandle`），新一轮刷新到来时自动取消未完成的旧读任务，并在返回前校验版本号，杜绝“旧结果晚到覆盖新状态”的竞态 Bug。
- **网络操作与本地只读不互斥**：`fetch` 进行期间用户仍可流畅浏览提交图、查看 Diff（仅写操作需排队或提示等待）。

### 3.5 Tauri IPC 契约设计

1. **多仓库隔离**：
   - 打开仓库调用 `open_repo(path)` 返回 `RepoSummary { repo_id, root_path, workdir, name, current_branch, state }`。
   - 后续所有命令首参均传 `repo_id`，由后端 `RepoRegistry` 查找上下文，杜绝前端传递任意文件路径越权执行。
2. **统一结构化错误模型**：
   ```rust
   #[derive(Serialize)]
   pub struct AppError {
       pub code: ErrorCode,        // NotARepo, GitNotFound, LockBusy, AuthFailed, Conflict, Cancelled, CommandFailed, ...
       pub message: String,        // 面向用户的简洁说明
       pub command: Option<String>,// 脱敏后的完整 git 命令（隐藏代理密码/Token）
       pub exit_code: Option<i32>,
       pub stderr: Option<String>, // 原始 stderr，支持前端一键复制
       pub retryable: bool,
   }
   ```
3. **通信通道分工**：
   - `invoke`：标准请求/响应（status、diff、stage、commit、graph 分页等）。
   - `tauri::ipc::Channel<ProgressEvent>`：绑定单次长任务（fetch/pull/push/clone/大搜索）的流式进度回报，避免全局事件串台。
   - `app.emit("repo://changed", RepoChangeEvent)`：文件监听器触发的轻量失效通知（仅携带 `repo_id` 和变化域 `scopes: ["status"] | ["refs", "graph"]`，前端由 TanStack Query 按需拉取）。
4. **安全与最小权限（Tauri 2 Capabilities）**：
   - 不向前端暴露通用 `shell` 执行权限与任意文件系统写权限；
   - 文件选择仅通过受控的 Dialog 插件；
   - 所有 Git 行为收口到强类型的 Rust Commands。

---

## 4. 核心功能技术方案

### 4.1 提交图（Commit Graph）与增量 Lane 布局算法

提交图与大仓库性能是本项目的第一技术难点，设计原则为：**后端做图遍历与增量 Lane 计算，前端只做纯虚拟化绘制**。

1. **后端 `GraphSession` 与分页状态**：
   - 提交图不能简单用无状态 `offset/limit` 翻页（否则跨页时泳道颜色与连线会断裂）。
   - 后端为每次查询条件（`repo_id` + 过滤条件：全部分支 / 当前分支 / 搜索词 / 路径过滤 / 排序模式）创建一个 `GraphSession`（LRU 缓存，按 `session_id` 索引），内部维护：
     - `gix` 拓扑遍历迭代器（优先利用 `.git/objects/info/commit-graph`）；
     - **跨页活跃轨道前沿（Frontier）**：`active_lanes: Vec<Option<LaneSlot>>`，记录当前每一列正在向下等待匹配的父提交 Oid 及其颜色编号。
   - 每次 `get_graph_page(session_id, cursor, page_size)`（默认每页 200 条）增量推进迭代器并同步计算布局，返回每行：
     ```rust
     pub struct GraphRow {
         pub commit: CommitSummary,  // oid, short_oid, parents, author, timestamp, subject, refs
         pub node_column: usize,     // 当前提交节点所在列
         pub node_color: u8,         // 颜色调色板索引
         pub is_merge: bool,
         pub incoming_lanes: Vec<LaneSegment>, // 从上一行接入的线
         pub outgoing_lanes: Vec<LaneSegment>, // 连向下一行的线（直行、分叉、合流贝塞尔控制点）
         pub max_columns: usize,     // 本行及之前所需最大列宽，用于自适应图列宽度
     }
     ```
2. **Lane 分配算法要点**（放在 `tine-git::graph::layout`，纯函数，便于 Rust 单测）：
   - 当遇到提交 `C`：
     - 若 `C` 已在 `active_lanes` 中占用一列或多列（多个子提交合并指向同一父提交）：取最左侧列作为 `node_column`，其余匹配列画合流曲线并入 `node_column` 并释放空位。
     - 若 `C` 不在 `active_lanes` 中（新分支头 / 孤立提交）：分配最左侧空闲槽位（或末尾新开一列）并分配与相邻列区分的颜色。
   - 处理 `C` 的父提交列表 `parents`：
     - 第一父提交（first-parent）：继承 `node_column` 与 `node_color`（保证主干分支拉直不断裂，这是视觉清晰度的核心）。
     - 其余父提交（merge parents）：若已在 `active_lanes` 中，直接画合流线连过去；否则分配新空列并画分叉曲线。
   - 末尾定期压缩右侧冗余空列，避免长历史后图宽无限右漂。
3. **前端虚拟化渲染**：
   - 使用 TanStack Virtual 仅渲染视口内约 30~50 行提交。
   - 左侧提交图采用**视口窗口大小的 Canvas（适配 `devicePixelRatio`）**或按行组合的轻量 SVG：
     - 若用 Canvas，严禁创建与 100k 行等高的整张 Canvas（会触发浏览器 Canvas 高度上限），而是固定为视口高度、随滚动偏移重绘可见行范围 `[startIndex - 2, endIndex + 2]`。
   - Refs 标签（本地分支、远程分支、Tag、HEAD、Stash）折叠显示超长列表，hover 显示完整信息。

### 4.2 Diff 视图与行/块级暂存（Hunk & Line Staging）

这是对标 Fork 的核心体验，也是边界条件最多的模块，**必须在 `tine-git::patch` 中封装严谨的纯函数构造器并配齐单测**。

1. **结构化 Diff 解析**：
   - 后端先用 `git diff --raw --numstat -z` 获取变更文件列表与增删行数，前端点击某个文件后再按需请求该文件的结构化 `FileDiff`：
     - 包含 `old_path`, `new_path`, `status`, `is_binary`, `is_truncated`, `eol_style`, `hunks: Vec<DiffHunk>`。
     - 大文件保护阈值（可配置，默认 > 2MB 或 > 20,000 行）：返回 `is_truncated = true` 提示，避免阻塞 IPC 与渲染，支持用户手动“强制加载”。
     - 二进制文件（如图片）后续可支持图片对比预览，初期明确展示二进制变更大小与新旧状态。
2. **行级 / 块级 Patch 构造规则**：
   - 输入：`FileDiff` 头部信息 + 目标 `Hunk` + 用户选中的行索引集合 `selected_lines`。
   - **Stage（Working Tree → Index，执行 `git apply --cached`）**：
     - 上下文行（`' '`）：保留。
     - 选中的 `+` 行：保留为 `+`（写入暂存区）。
     - 未选中的 `+` 行：**丢弃**（本次不暂存）。
     - 选中的 `-` 行：保留为 `-`（从暂存区删除）。
     - 未选中的 `-` 行：**转为上下文行 `' '`**（保留在暂存区中）。
   - **Unstage（Index → HEAD，执行 `git apply --cached --reverse`）**：
     - 逻辑对称：未选中的 `-` 行丢弃；未选中的 `+` 行转为上下文行 `' '`；选中行保持原样，交由 `--reverse` 反向撤回。
   - **Discard（丢弃工作区选中行，执行 `git apply --reverse`）**：
     - 规则同 Unstage（反向作用到 Working Tree），前端对 Discard 提供二次确认或可配置提醒。
   - **Hunk Header 精确重算**：
     - 遍历构造后的行，统计 `old_count = count(' ' | '-')`、`new_count = count(' ' | '+')`，重写 `@@ -old_start,old_count +new_start,new_count @@`。
3. **关键边界处理（必须单测覆盖）**：
   - **原始换行符保真**：Diff 行对象必须保留原始行尾字节（`\r\n` vs `\n`），构造 patch 时按原字节拼接，绝不能统一 `.lines()` 再 join `\n`，否则 Windows 仓库会报 `corrupt patch` 或悄悄破坏行尾。
   - **文件末尾无换行符（`\ No newline at end of file`）**：正确跟踪该标记归属于前一条 `-` 还是 `+` 行，避免遗漏或错位。
   - **Untracked 新文件**：支持整文件 `git add`；若用户对未追踪文件执行行级暂存，构造 `--- /dev/null` / `+++ b/<path>` 的新文件 patch 喂给 `git apply --cached`（或先 `git add -N` intent-to-add 再按常规处理）。
   - **连续删除/新增交错选区**：正确处理连续 `-` 后接 `+` 区块中只选部分行的行号偏移。

### 4.3 交互式 Rebase（Interactive Rebase）

避免使用跨平台兼容性极差的临时 Shell/Batch 脚本，采用 **复用内置轻量 Helper + 本地 IPC 握手** 方案：

```mermaid
sequenceDiagram
    participant UI as 前端 Rebase 视图
    participant Main as Tine 主进程 (Rust)
    participant Git as git rebase -i 子进程
    participant Helper as tine-editor-helper (或主程序无头子模式)

    UI->>Main: start_interactive_rebase(repo_id, base_commit)
    Main->>Main: 创建一次性本地 IPC 监听 + 随机 Token
    Main->>Git: 启动 git rebase -i <base><br/>GIT_SEQUENCE_EDITOR=tine-helper<br/>TINE_IPC_ADDR=... TINE_TOKEN=...
    Git->>Helper: 调用编辑器，传入 .git/rebase-merge/git-rebase-todo
    Helper->>Main: 通过本地 IPC 上报 todo 路径（携带 Token），阻塞等待响应
    Main->>UI: 读取并解析 todo，推送待编辑计划
    UI->>UI: 用户拖拽排序 / 修改动作 (pick/reword/edit/squash/fixup/drop)
    UI->>Main: submit_rebase_plan(plan) 或 cancel_rebase()
    Main->>Main: 校验规则（如首条非 drop 项不能为 squash/fixup）并写回 todo 文件
    Main->>Helper: 返回继续(exit 0) 或 取消(清空 todo / exit 1)
    Helper-->>Git: 退出，Git 按计划执行 Rebase
    Git-->>Main: 完成 / 遇冲突暂停 / 遇 edit 暂停
    Main->>UI: 推送最终状态（正常完成或展示 Rebase 暂停横幅）
```

- **同样机制复用**：将 `GIT_EDITOR` 也指向同一 helper，在 `reword` 或 `squash` 合并提交信息时平滑弹出内置提交信息编辑框，而非卡死或拉起系统 Vim/Notepad。
- **仓库进行中状态检测**：检测到 `.git/rebase-merge`、`.git/rebase-apply`、`.git/MERGE_HEAD`、`.git/CHERRY_PICK_HEAD`、`.git/REVERT_HEAD` 时，界面顶部固定显示状态横幅，提供 **Continue / Skip / Abort** 及进度提示（如 `Rebasing 2/5`）。

### 4.3.1 Cherry-pick 与 Revert（M2 Part 4）

1. **后端模块**：`tine-git::commit_operation` 独立承载 `types / preview / execute`，复用既有 `RepoOperationKind / RepoOperationState`、结构化 `GitError` 与 `GixRepoHandle` 提交元数据读取；Tauri 命令层仅做仓库上下文解析、每仓库写锁与序列化，不在命令或前端堆积 Git 逻辑。
2. **预览与执行分离**：
   - `preview_commit_operation` 严格只读：校验完整 Commit OID 且对象确为 commit，读取作者/时间/消息/parents、每个 parent 的引用信息、`git diff-tree` 文件与增删统计，并检查 Bare、Unborn HEAD、Detached HEAD、进行中的 Git 操作/sequencer、Tine Rebase 编辑会话、暂存/未暂存/未追踪/冲突状态及 merge commit 的 Mainline Parent 要求，返回结构化 blockers。
   - 合并提交选定主线后才计算文件列表，使用所选父提交与合并提交的两棵树做比较。Revert 使用 `-R` 展示反向变更。切换主线时若目标分支或 HEAD 已变化，必须重新预览。
   - `execute_commit_operation` 在 Tauri 命令层持有每仓库写锁后重新校验仓库身份、HEAD OID、当前分支（因此切换到指向同一 HEAD 的另一分支也会被识别）、来源提交、Mainline Parent 序号、进行中操作与工作区/索引状态；预览后的状态变化返回 `StaleSnapshot`，不会修改仓库。
   - 仅通过独立 argv 调用 `git cherry-pick [-x] [-m N] <oid>` 与 `git revert --no-edit [-m N] <oid>`，不拼接 shell，不接受任意 refs/参数；设置 `GIT_EDITOR=:`、`GIT_SEQUENCE_EDITOR=:` 与 `GIT_MERGE_AUTOEDIT=no` 避免终端交互，并保留 Git 自身 hooks/配置语义与命令日志。兼容 Git 2.30（不使用较新版本才有的 `--empty` 参数）。
3. **空结果与普通失败区分**：执行后结合退出码、Git 元数据（`CHERRY_PICK_HEAD / REVERT_HEAD / sequencer/`，按真实 Git 目录解析，兼容 linked worktree）、`git status --porcelain=v2`、HEAD 是否变化以及 Git 空结果提示综合判断；重复/空 Cherry-pick 与空 Revert 返回 `outcome = empty`，若 Git 保留了操作状态则横幅标记 `pauseReason = empty`、禁用 Continue 并提供 Skip/Abort，若未保留状态则不显示虚假横幅；其他非零退出保留为 `CommandFailed` 与 stderr/命令日志。
4. **冲突恢复**：跳过或中止前检查未保存的冲突编辑。后端持有写锁时核对横幅中的操作类型、暂停提交和分支，拒绝用过期的确认操作另一场合并。Cherry-pick/Revert 冲突沿用既有 `RepoOperationState` 横幅与 Local Changes / 三方合并编辑器。`Continue` 前校验冲突已清空并暂存；冲突解决后结果为空时进入 empty 暂停，`Continue` 返回明确错误，需 Skip 或 Abort。`Skip / Abort` 在 UI 二次确认，均使用 Git 原生命令清理状态；外部终端操作后由状态读取与文件监听（新增 `sequencer/`、`MERGE_MSG`、`AUTO_MERGE` 元数据监听）自动刷新。
5. **前端交互**：提交图行右键菜单与提交详情面板按钮作为统一入口；可复用的 `CommitOperationDialog` 展示提交/目标/统计信息、Mainline Parent 单选与引用、Cherry-pick `-x`、具体禁用原因及影响说明。异步预览响应带递增序号与仓库/目标校验，防止旧响应覆盖或跨仓库误用；执行使用提交闸门与 loading 禁用避免重复提交；冲突结果自动切到 Local Changes，完成结果刷新缓存并选中、滚动到新提交，空结果与失败分别以非错误提示/结构化错误呈现。

### 4.4 冲突三方合并（3-Way Merge）

1. **冲突识别**：从 `git status --porcelain=v2 -z` 的 `u` 记录直接提取冲突类型（`UU` 双方修改、`AA` 双方新增、`DD` 双方删除、`UD`/`DU`/`AU`/`UA` 删除与修改冲突）以及 stage 1/2/3 的精确 Blob Oid（`h1`/`h2`/`h3`）。
2. **内容读取**：直接通过 `gix` 按 `h1/h2/h3` 读取 Base（共同祖先）、Ours（当前分支）、Theirs（合入分支）原文，并读取工作区当前文件。
3. **分类解决策略**：
   - **文本冲突（`UU`/`AA`）**：后端计算三方冲突块区间；前端提供三栏视图（Ours | Base/Result | Theirs，或上二下一的 Fork 风格三栏），支持单块一键采纳 Ours / Theirs / Both（可调顺序），并在结果栏用 CodeMirror 6 手动微调。
   - **修改/删除冲突（`UD`/`DU`/`AU`/`UA`）**：清晰展示双方行为，提供“保留我方版本 / 保留对方版本 / 删除文件”按钮。
   - **二进制冲突**：展示双方文件大小与元信息，提供“使用 Ours / 使用 Theirs”（对应 `git checkout --ours/--theirs`）。
4. **标记完成**：保存结果到工作区后提供“保存并标记为已解决（`git add -- <path>`）”，所有冲突清空后高亮提示继续 Merge/Rebase/Cherry-pick。

**实现补充（M2 Part 3）**：`tine-git::conflict` 独立承载冲突元数据、三方读取、合并与写入。三方合并基于成熟 Rust crate `similar` 的结构化 `TextMerge`（Myers 行级 diff）计算冲突区域，而不是解析工作区冲突标记正则；对默认 `merge.conflictStyle` 下 Git 合并相近冲突块的行为做“原始 Git 冲突文件识别”，保留工作区手动修改并映射到语义冲突块。读取阶段用 `gix` 校验并读取 stage 1/2/3 blob，检测到 `text`/`eol`/`crlf`/`core.autocrlf` 等属性时通过 `git cat-file --filters` 取得与工作区一致的行尾/编码视图；写入前按原工作区未修改行的行尾保留并遵循 Git 工作区转换语义，保留 BOM、无末尾换行与可执行位。自定义 clean/smudge filter、LFS、`working-tree-encoding` 与特殊文件只提供整文件安全操作。每次保存/采纳/删除/标记解决都携带由仓库身份、路径、冲突类型、stage OID/文件模式、工作区文件摘要与 Git 操作上下文计算出的快照摘要，并在持有每仓库写锁后重新校验；前端结果编辑以 CodeMirror 6 `StateField` 与 `ChangeDesc.mapPos` 跟踪冲突块区间，并通过 `invertedEffects` 将解决状态同步进撤销/重做历史。

### 4.5 文件监听（File Watcher）与缓存失效策略

文件监听不当极易导致大仓库 CPU 满载或界面反复闪烁，采用**分层监听 + 忽略过滤 + 按域失效**：

1. **分层监听目标**：
   - **Git 元数据层（高优先级）**：仅监听 `.git/HEAD`、`.git/index`、`.git/refs/`（递归）、`.git/packed-refs`、`.git/MERGE_HEAD`、`.git/MERGE_MSG`、`.git/AUTO_MERGE`、`.git/REBASE_HEAD`、`.git/CHERRY_PICK_HEAD`、`.git/REVERT_HEAD`、`.git/rebase-merge/`、`.git/rebase-apply/`、`.git/sequencer/`。**绝不递归监听整个 `.git/objects/` 与 `.git/logs/`**。
   - **工作区层**：监听工作区目录，但在事件回调前用 `.gitignore`（或 `ignore` crate）及常见构建目录规则过滤掉被忽略路径，防止 `target/`、`node_modules/` 编译构建引发事件风暴。
2. **去抖与防自激**：
   - 合并 200ms 窗口内的连续事件；
   - 应用自身执行写命令期间可临时抑制重复刷新，待写命令结束统一精准派发一次失效事件。
3. **粒度化失效（Cache Invalidation）**：
   - 仅工作区文件或 `.git/index` 变化 → 派发 `scopes: ["status"]`（只刷工作区状态和当前选中文件 Diff，**不重算提交图**）。
   - `.git/HEAD`、`.git/refs/**`、`.git/packed-refs`、状态文件变化 → 派发 `scopes: ["status", "refs", "graph"]`。
4. **保底机制（Window Focus Refresh）**：
   - 当窗口从后台切回前台且距离上次刷新超过一定时间（如 2 秒）时，触发一次轻量级状态检查，弥补 WSL / 网络映射盘 / Linux inotify 限额下偶发的丢事件问题。
   - 多标签页模式下，非当前激活标签的仓库挂起实时工作区监听（仅在切回标签时补刷一次），显著降低多仓库常驻资源占用。

### 4.6 远程认证、内网代理与多仓库管理

- **凭据与认证**：完全复用系统配置（Git Credential Manager / macOS Keychain / libsecret / SSH Agent / GPG Agent）。遇到认证失败时解析 stderr 给出明确引导，不拦截或存储凭据。
- **每仓库代理（含内网 TFS/NTLM 场景）**：
  - 在应用本地配置中支持为每个仓库单独设置代理模式：`跟随系统/Git配置` / `禁用代理` / `自定义 HTTP(S) 代理（如 http://127.0.0.1:xxxx 本地 NTLM 代理）`。
  - 执行 `fetch`/`pull`/`push`/`ls-remote` 等远程命令时，通过命令行 `-c http.proxy=...` 或子进程环境变量注入，**不修改仓库 `.git/config` 也不污染全局配置**。
  - 若代理 URL 含凭据，日志与错误信息中自动脱敏。
- **多仓库多标签**：
  - 支持同时打开多个仓库标签页、收藏/分组仓库（书签树）、快速切换仓库（`Ctrl+K` / `Cmd+K`）。

### 4.7 本地持久化与可观测性

- **配置存储**：放在系统标准应用配置目录（Tauri `app_config_dir()`）：
  - `settings.json`：主题、字体、Git 路径、Diff 偏好、快捷键覆盖等；
  - `repos.json`：最近打开仓库、书签分组、每仓库代理及界面状态。
  - 所有写入均采用 **写临时文件 → `fsync` → 原子 `rename`**，防止异常断电损坏配置。
- **日志与诊断**：
  - 后端使用 `tracing` + `tracing-appender` 输出本地滚动日志，默认仅落盘不遥测上报，菜单提供“打开日志目录 / 导出诊断包”。
  - **内置 Git Command Log 面板**：保留最近 N 条（如 500 条）Git 执行记录（时间戳、脱敏命令、耗时 ms、退出码、stderr 摘要），方便开发者透明了解 Tine 底层执行的每条 Git 命令。

---

## 5. 前端架构设计

### 5.1 技术栈

- **框架**：React 19 + TypeScript（严格模式 `strict: true`）+ Vite
- **UI 基础**：Tailwind CSS + Radix UI / shadcn 组件（保证无障碍焦点管理、键盘导航与右键菜单体验）
- **状态分层**：
  - **Zustand**：纯前端 UI 状态（当前激活仓库标签、侧边栏折叠、选中提交/文件、Diff 模式 unified/side-by-side、主题、面板拖拽尺寸）。
  - **TanStack Query**：所有来自后端的异步 Git 数据缓存，统一 Query Key 规范：
    - `["repo", repoId, "status"]`
    - `["repo", repoId, "refs"]`
    - `["repo", repoId, "graph", filterHash]`（配合 `useInfiniteQuery`）
    - `["repo", repoId, "diff", scope, filePath]`
    - 收到后端 `repo://changed` 事件后按 `scopes` 精准 `invalidateQueries`。
- **虚拟列表**：TanStack Virtual（用于提交图、变更文件列表、大型 Diff 行列表、Blame 视图）。
- **IPC 类型安全**：使用 `ts-rs` 或 `tauri-specta` 从 Rust 结构体自动生成 TypeScript IPC 绑定与类型定义，杜绝前后端字段拼写漂移。

### 5.2 交互效率设计（对标 Fork 的关键细节）

- **全键盘与快捷键体系**：支持自定义快捷键与高频单键/组合键（如 `Space` 暂存选中文件/行、`Ctrl+Enter` 提交、`F5` 刷新、`Ctrl+K` 命令面板与快速切换分支/仓库）。
- **统一右键上下文菜单**：提交节点、分支、标签、文件、Hunk 均提供完整上下文操作。
- **主题与设计 Token**：基于 CSS Variables 构建亮/暗主题，特别为提交图轨道色板（8~12 种在亮/暗模式下均具高对比度的颜色）和 Diff 增删/行内词级高亮定义独立语义 Token。
- **国际化（i18n）**：从 M1 开始文案走 i18n key（默认内置简体中文 + English）。

---

## 6. 仓库与工程结构

采用 **Cargo Workspace**，将纯 Git 引擎抽离为完全独立于 Tauri 的 `tine-git` crate，便于单元测试、基准测试以及未来复用到 CLI 或其他前端。

```text
Tine/
├─ Cargo.toml                     # Rust Workspace 根配置
├─ package.json                   # 前端依赖与脚本（推荐使用 pnpm）
├─ crates/
│  └─ tine-git/                   # 纯 Rust Git 引擎（零 Tauri 依赖）
│     ├─ Cargo.toml
│     ├─ benches/                 # 100k 提交图与解析器 criterion 基准测试
│     ├─ tests/                   # 真实临时仓库集成测试 + CLI 输出 fixture
│     └─ src/
│        ├─ lib.rs
│        ├─ error.rs              # 统一 GitError
│        ├─ cli/                  # GitCommandRunner、进度解析、取消、参数安全
│        ├─ read/                 # 基于 gix 的仓库/refs/objects/graph 遍历
│        ├─ graph/                # 增量 Lane 布局算法（纯函数）
│        ├─ parse/                # status v2 / diff / blame / rebase-todo 解析器
│        └─ patch/                # 行/块级 patch 构造与边界处理
├─ src-tauri/                     # 薄 Tauri 2 胶水层
│  ├─ Cargo.toml
│  ├─ tauri.conf.json
│  ├─ capabilities/               # Tauri 2 最小权限声明
│  └─ src/
│     ├─ main.rs                  # 入口（含 helper 无头子模式判断）
│     ├─ state.rs                 # RepoRegistry、任务取消表、GraphSession 缓存
│     ├─ commands/                # 薄 IPC 命令层
│     ├─ services/                # 编排 tine-git、并发写队列、配置与代理注入
│     ├─ watcher.rs               # 分层文件监听与去抖
│     └─ config.rs                # 原子写配置管理
├─ src/                           # React 前端
│  ├─ app/                        # 路由、多标签壳层、全局快捷键、错误边界
│  ├─ features/
│  │  ├─ graph/                   # 提交图 Canvas/SVG + 虚拟滚动
│  │  ├─ changes/                 # 工作区/暂存区双列表 + 提交面板
│  │  ├─ diff/                    # 虚拟化 Diff + 行/块级暂存交互
│  │  ├─ branches/                # 分支/远程/标签/Stash 侧边栏树
│  │  ├─ rebase/                  # 交互式 Rebase 编排界面
│  │  ├─ conflict/                # 三方冲突合并视图（CodeMirror 6）
│  │  ├─ history/                 # Blame / 单文件历史
│  │  └─ command-log/             # Git 命令日志抽屉
│  ├─ components/                 # 通用 UI 基础组件
│  ├─ stores/                     # Zustand stores
│  └─ lib/                        # 生成的 IPC 绑定、QueryClient、i18n
├─ .github/workflows/             # CI（clippy / cargo test / tsc / build 矩阵）
└─ docs/
   └─ technical-proposal.md       # 本文档
```

### CI/CD 与发版规划

- **PR 检查流水线**：
  - Rust：`cargo fmt --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo test --workspace`（在 Windows 与 Linux runner 上双跑，尽早暴露 CRLF / 路径分隔符 / `CREATE_NO_WINDOW` 问题）。
  - 前端：`pnpm typecheck`、`pnpm lint`、`pnpm test`。
- **发版构建**：GitHub Actions 矩阵构建 Windows（NSIS/MSI）、Linux（AppImage/deb）、macOS（dmg），接入 Tauri Updater 签名产物。Windows 代码签名证书与 macOS 公证（Notarization）在接近 1.0 时按需规划。

---

## 7. 非功能要求与性能基准

### 7.1 量化性能指标

| 指标项 | 测试基准 | 目标值 |
|---|---|---|
| 冷启动至主界面可交互 | 普通开发机 SSD | < 800 ms |
| 10 万级提交仓库首屏提交图 | 合成 100k commits 或 `git.git` / `linux.git` | 首屏（前 200 条含 lane 布局）< 1,000 ms |
| 提交图翻页与滚动 | 持续快速滚动 10 万条记录 | 60 FPS，翻页加载 < 50 ms |
| 状态刷新耗时 | 中型仓库（~10,000 文件） | < 200 ms |
| 常驻内存占用 | 打开 1 个中型仓库 | < 150 MB（后端 + WebView） |

### 7.2 基准验证策略

- 在 **M0 阶段**即编写脚本生成或克隆一个包含 100k+ 提交、数百分支与大量合并节点的真实测试仓库，在 `crates/tine-git/benches/` 中对 `gix` 遍历 + Lane 算法做微基准测试，并在前端真实压测虚拟滚动帧率与内存占用，确认架构无瓶颈后再铺开业务功能。

---

## 8. 测试与质量策略

1. **Rust 单元测试（纯函数）**：
   - 提交图 Lane 分配算法：单链、分叉、多路合并（Octopus merge）、跨页衔接一致性（一次算 100 条 vs 分 5 页每次 20 条结果必须完全一致）。
   - 解析器 Fixture 测试：`git status --porcelain=v2 -z`（含重命名、中文路径、空格路径、7 种冲突码、子模块）、unified diff、rebase-todo、进度 stderr 输出。
   - 行级暂存 Patch 构造器：CRLF/LF 混合、无末尾换行符、部分选中增删交错、首尾边界行。
2. **Rust 集成测试（真实临时仓库）**：
   - 使用 `tempfile::TempDir` + 真实 `git` 构建端到端测试，覆盖 stage/unstage/行级暂存后校验 `git diff --cached` 结果、merge 冲突生成与解决、交互式 rebase 完整流程、取消长任务无残留进程。
   - 明确并在 CI 注明最低支持 Git 版本（2.30+）。
3. **前端测试**：
   - Vitest 覆盖选区计算、状态机逻辑；
   - Playwright（在核心稳定后）覆盖打开仓库、暂存提交、分支切换、Diff 浏览等关键路径。

---

## 9. 里程碑与验收标准（DoD）

| 阶段 | 周期估算 | 核心范围 | 验收标准（Definition of Done） |
|---|---|---|---|
| **M0 原型与风险验证** | 1–2 周 | Workspace 脚手架、`tine-git` 骨架、Git 环境检测、`open_repo`、`get_status`、`get_graph_page`、最小提交图与文件状态界面 | 1. Linux 与 Windows 均可编译运行；<br/>2. 100k 提交仓库首屏 < 1s，翻页连线无断裂错位；<br/>3. `tine-git` 含首批单测与 CI 通过。 |
| **M1 日常可用** | 3–5 周 | 整文件暂存/取消暂存/丢弃、Commit/Amend、分支/标签/Remote CRUD、Fetch/Pull/Push（含进度与取消）、结构化 Diff 视图、Stash、文件监听、Command Log | 开发者可在日常开发中替代 80% 终端操作；后台刷新不触发 `index.lock` 冲突；报错可一键复制完整命令与 stderr。 |
| **M2 对标 Fork 核心卖点** | 4–6 周 | 行/块级暂存与丢弃、交互式 Rebase（拖拽编排 + 暂停恢复）、三方冲突合并视图（CodeMirror 6）、Cherry-pick / Revert、Blame 与单文件历史 | 行级暂存通过 CRLF/无换行符等全套边界集成测试；可在 UI 完整走完含冲突的 `rebase -i` 闭环。 |
| **M3 打磨与 1.0 发布** | 持续 | 多标签多仓库与后台挂起、每仓库代理、Submodule / Worktree / LFS 基础管理、主题与快捷键体系、i18n、自动更新、安装包与官网文档 | 多平台安装器构建通过；连续高强度使用无明显内存泄漏；文档与发行说明完备。 |

---

## 10. 风险清单与缓解措施

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| 大仓库提交图首屏慢或跨页 Lane 断线 | 核心体验崩塌 | M0 优先用 100k 仓库压测；后端维护 `GraphSession` 前沿状态并写“单次 vs 分页一致性”单测 |
| 行级暂存 Patch 在特殊文件下报 `corrupt patch` | 高频核心功能不可用 | 严格保留原始字节行尾（CRLF/LF）与 `\ No newline` 标记；在 Windows + Linux 双环境用真实 `git apply` 跑集成测试 |
| 后台 `status` 轮询/监听与用户操作争抢 `index.lock` | 影响终端和其他工具 | 所有只读命令强制 `GIT_OPTIONAL_LOCKS=0`；写操作走每仓库串行队列；监听过滤 `.gitignore` |
| `gix` 某些小众仓库特性兼容问题（如特殊 extension / sha256） | 特定仓库打不开或显示异常 | 读路径通过 trait 抽象，异常时可清晰降级到 CLI 回退路径并记录告警日志 |
| Windows 下子进程闪烁、路径长度（>260 字符）、编码乱码 | Windows 用户体验差 | 统一 `CREATE_NO_WINDOW`、`-c core.quotepath=false`、`-z` NUL 解析；CI 强制跑 Windows 测试 |
| 版权与长期维护风险 | 法律纠纷或项目停滞 | 严格独立设计 UI 视觉、图标与文案，绝不复用 Fork 素材；保持模块清晰，降低外部贡献门槛 |

---

## 11. M0 开工清单（Handoff）

1. **仓库基础配置**：补充 `.gitignore`、`LICENSE`（MIT）、`README.md`，并推送初始提交到 `https://github.com/ghost0211/Tine.git`。
2. **搭建工程骨架**：
   - 初始化 Cargo Workspace（`crates/tine-git` + `src-tauri`）；
   - 初始化 Tauri 2 + React 19 + TypeScript + Vite + Tailwind + pnpm；
   - 接入 `ts-rs`（或 `tauri-specta`）与基础 GitHub Actions CI。
3. **实现 M0 最小竖切（Vertical Slice）**：
   - `tine-git` 实现：Git 版本检测、`GitCommandRunner`、`open_repo`、`get_status`（porcelain v2 -z）、`GraphSession`（`gix` 遍历 + 增量 Lane 布局）。
   - 前端实现：打开仓库弹窗、极简三栏壳层、虚拟滚动提交图（Canvas/SVG）与工作区变更文件列表。
4. **M0 基准验收**：用 100k 提交测试仓库实测首屏时间、翻页连贯性与内存占用，达标后进入 M1。
