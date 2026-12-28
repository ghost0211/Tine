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
| **差异与追溯读** | Blame / 文件历史 | 受控 CLI：`git blame --porcelain [-w/-M/-C]` / `git log --follow -M --raw --numstat -z`；历史文件内容用 `gix` tree+blob；历史 Diff 用显式父提交两树对比 | 路径重命名追踪与行归属由原生 Git 保证；有界读取、流式分页、会话清理与取消 |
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
7. **历史/Blame 流式与有界读取（M2 Part 5 扩展）**：
   - `GitCommandRunner::spawn_read_process` 复用同一套只读环境与 Windows 无窗口参数，提供可取消的持久 `stdout` 流进程（文件历史会话）与有界 `run_read_bounded`（Blame、历史 Diff）；`stderr` 同样有界排空，防止大输出撑爆内存或阻塞 Git。
   - 新增结构化错误 `OutputLimitExceeded`；读取带全局超时与 `watch` 取消信号；历史会话关闭/仓库关闭时终止子进程并清理注册表，Blame/历史 Diff/历史内容支持前端 `AbortSignal` 通过 `task_id` 取消。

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

- **过期操作保护**。Rebase 的 Continue、Skip 和 Abort 随请求传入横幅快照。Tauri 获取仓库写锁后重新读取 Git 元数据，核对操作类型、分支、暂停提交、交互模式和步骤进度。Skip 和 Abort 还要核对暂停原因及冲突数量。外部暂存解决结果后可以继续同一步骤，跳过或中止需要重新确认。应用重启后恢复的操作也执行相同校验。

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
- **每仓库代理（含内网 TFS/NTLM 场景，M3 Part 2 已实现）**：
  - 在 `repos.json` 的 `repoSettings.<canonicalPath>.proxy` 中为每个仓库单独设置代理模式：`followSystem`（默认，跟随系统/Git 配置）/ `disabled`（禁用代理直连）/ `custom`（自定义无凭据 HTTP/HTTPS 代理，如 `http://127.0.0.1:3128` 本地 NTLM 转发代理）。详细设计与验证见 [M3 Part 2 文档](m3-part2-proxy.md)。
  - 仅在目标操作涉及 HTTP(S) 有效 URL（含 `insteadOf`/`pushInsteadOf`）且运行 `fetch`/`pull`/`push`/`ls-remote` 时，通过 `-c http.proxy=...` 与 `-c remote.<name>.proxy=...` 注入，并在 `disabled`/`custom` 模式下从该子进程移除 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY`（含小写）以覆盖 `http.<url>.proxy`、`remote.<name>.proxy` 及 `NO_PROXY` 绕过问题；兼容 Git 2.30，不修改仓库 `.git/config`、全局 Git 配置或 Tine 进程环境，不禁用 TLS 校验。
  - 拒绝在自定义代理 URL 中嵌入凭据，并对命令日志、进度事件、错误详情、连接测试结果及 `Debug` 输出执行全链路脱敏（URL userinfo、查询参数/片段、Authorization/Proxy-Authorization 头、`Bearer`/`Basic` 令牌）。
  - 通过只读 `git ls-remote` 提供连接测试（支持未保存草稿、多 remote 选择、非 HTTP 范围提示、空仓库识别、超时/取消与多信号错误分类）。
- **多仓库多标签**：
  - 支持同时打开多个仓库标签页、收藏/分组仓库（书签树）、快速切换仓库（`Ctrl+K` / `Cmd+K`）。

### 4.7 本地持久化与可观测性

- **配置存储**：放在系统标准应用配置目录（Tauri `app_config_dir()`）：
  - `settings.json`：主题、UI/代码字体与字号等全局应用偏好（M3 Part 6 已落地，预留 Git 路径、Diff 偏好、快捷键、语言等扩展段）；
  - `repos.json`：最近打开仓库、书签分组、每仓库代理及界面状态。
  - 所有写入均采用 **写临时文件 → `fsync` → 原子 `rename`**，防止异常断电损坏配置。
- **日志与诊断**：
  - 后端使用 `tracing` + `tracing-appender` 输出本地滚动日志，默认仅落盘不遥测上报，菜单提供“打开日志目录 / 导出诊断包”。
  - **内置 Git Command Log 面板**：保留最近 N 条（如 500 条）Git 执行记录（时间戳、脱敏命令、耗时 ms、退出码、stderr 摘要），方便开发者透明了解 Tine 底层执行的每条 Git 命令。

---

### 4.8 文件历史、Blame 与历史版本（M2 Part 5 实现）

1. **后端模块（`tine-git::history` + `tine-git::parse`）**：
   - `history/types.rs`：`FileHistoryRequest / FileHistoryEntry / FileHistoryPage / FileHistoryStartInfo`、`BlameRequest / BlameOptions / BlameResult / BlameCommit / BlameOriginGroup / BlameLine / BlamePrevious / PreviousBlameRequest / PreviousBlameTarget`、`HistoricalFileRequest / HistoricalFileContent / HistoricalFileKind / HistoricalFileDiffRequest / HistoricalFileDiffResult`，复用 `FileChangeKind / FileDiff / CommitMetadata / GitError`。
   - `history/log.rs`：`FileHistorySession` 启动一个持久 `git log --follow -M --no-color --no-ext-diff --no-textconv --encoding=UTF-8 --raw --numstat -z --format=%x1e%H%x00%an%x00%ae%x00%at%x00%ct%x00%P%x00%s <start_oid> -- <path>` 子进程；后台 actor 仅在收到分页请求时按 16 KiB 块读取 stdout，使用 16 进制 NUL 流解析器增量产出条目，利用管道背压避免缓冲完整历史；每页默认 50、上限 200，并在当前页填满后额外读取最多一条作为 `has_more` 精确判定；会话固定启动时解析的起始 Commit OID（HEAD 或显式提交），游标 `session_id:delivered_count` 严格校验顺序，仓库关闭/会话淘汰/退出时终止进程并释放资源。
   - `parse/file_history.rs`：增量 NUL token 状态机解析 `0x1e` 提交头、6 个固定元数据字段与 `--raw --numstat -z` 文件记录（A/M/D/R/C/T、重命名双路径、numstat 增删/二进制 `-`）；路径严格按 UTF-8 校验，无法无损表示时返回 `InvalidInput` 而非静默替换；维护最新→最旧的真实路径映射：重命名条目 `path=新路径, origPath=旧路径`，下一条旧提交使用旧路径继续追踪，删除条目 `file_exists=false`，同路径删除后重建保持 Added/Deleted 记录。token 上限 512 KiB 防止异常输出占用无界内存。
   - `history/blame.rs` + `parse/blame.rs`：先按源文件（历史 blob 或安全工作区文件）做大小/行数/单行宽度/二进制/UTF-8/符号链接/Gitlink 检查，默认 2 MiB、20,000 行、单行 50,000 字节，硬上限 16 MiB、200,000 行、单行 1,000,000 字节；通过后调用有界 `git blame --no-textconv --porcelain [-w] [-M] [-C] [<oid>] -- <path>`（stdout 上限 64 MiB，可取消、超时与 Windows 无窗口）。porcelain 解析器按块头 `<oid> <orig> <final> [<count>]`、可选元数据（author/committer/time/tz/summary/filename/previous/boundary）与 Tab 内容行解析：commit 元数据按 OID 字典去重，`BlameLine` 只保存 `group_index / original_line_no / final_line_no / content / eol`，`BlameOriginGroup` 单独保存每个连续来源块的 `path/previous/boundary`（避免跨块错误合并）；全零 OID 统一映射为 `commit_index=None`（未提交行），不构造虚假作者/SHA/时间，忽略 porcelain 的 "Not Committed Yet" 元数据；支持重复提交省略元数据、CRLF、Tab/Unicode、空文件、无末尾换行（按源文件是否以换行结尾修正最后一行 eol）；非法/截断/非 UTF-8 内容返回结构化错误。
   - `history/content.rs`：使用 `gix` 直接读取 commit tree（`lookup_entry_by_path`）与 blob header，先检查对象类型、模式与大小再决定是否加载 blob（不 checkout、不触碰索引/工作区）。覆盖 100644/100755、symlink（120000）、gitlink（160000）、tree、缺失路径；输出 `HistoricalFileContent` 包含大小/行数/是否二进制/是否大文件/截断标志/内容/可确认加载标志/父提交 fallback/LFS 指针/BOM/可执行位等。缺失路径会查找第一个包含该路径的父提交作为 fallback（删除提交不直接读取不存在的 blob）。工作区读取通过 `resolve_worktree_entry_path` 拒绝 symlink 逃逸与 `.git` 路径。
   - `history/diff.rs`：历史文件 Diff 使用显式两树比较：非根提交取所选父提交（默认第一父提交，1-based `parent_index` 校验）执行受控 `git diff --no-color --no-ext-diff --no-textconv -M -U3 --src-prefix=a/ --dst-prefix=b/ <base> <oid> -- [oldPath] <path>`；根提交使用 `diff-tree --root --no-commit-id`；合并提交不会混合多个父提交，返回 `base_oid/base_short_oid/base_subject/parent_index/is_merge/parents` 供界面显示比较基准与 Parent 选择。同步修复原有 `DiffTarget::CommitFile`：新增可选 `oldPath`（camelCase serde 字段）与 `parentIndex`，按显式父提交两树比较并正确识别重命名；`get_commit_detail` 同样改为显式第一父提交，避免旧 `-m --first-parent` 混入两个父节点差异。
   - `parse/blame.rs` / `parse/file_history.rs` 与 `history` 模块均有独立纯函数单测；`tests/history.rs` 使用临时真实 Git 仓库覆盖重命名、分页、删除/重建、分支、合并、特殊文件名、Blame 选项/未提交行/零 OID/CRLF/无换行/二进制/非 UTF-8/大文件/单行超长、历史内容/Diff/只读快照与 Bare 仓库。
2. **历史分页与重命名追踪设计**：
   - 每个 `start_file_history` 会话固定解析一次起始 OID（显式提交或当时 HEAD）与路径，后续分页在同一进程/同一解析状态上继续，因此 HEAD 变化、分支切换或新提交不会影响旧会话；前端 query key 同时包含 repoId、workspaceId、start kind/oid 与历史路径，重新打开会创建新会话。
   - `FileHistoryStreamParser` 在解析新→旧提交时维护 `tracked_path`：`R/C` 记录输出 `path=新路径, origPath=旧路径` 并将 `tracked_path` 切到旧路径，使下一页（包括恰好跨越重命名提交的分页边界）继续匹配旧路径历史，不重不漏；删除/重建记录保留各自 `Added/Deleted` 状态与 `file_exists`。
   - AppState 维护 session_id → { repo_id, FileHistorySession } 与 按创建顺序淘汰的队列（最多 16 个会话）；`close_file_history`、`close_repo`、应用退出与 容量淘汰均调用 `session.shutdown()` 终止子进程，仓库归属校验防止跨仓库复用 session_id。
3. **Blame 数据结构与 Previous Revision**：
   - `BlameResult.commits` 去重存储完整提交元数据；`groups` 每个连续来源块一条（`commit_index: Option<u32>, path, previous, boundary`）；`lines` 每行一条（`final_line_no, original_line_no, group_index, content, eol`），JSON 体积随行数线性且不重复作者/邮箱/摘要。
   - 工作区 Blame 的零 OID 组映射 `commit_index=None`；前端 `buildBlameRows` 将 `groups/lines/commits` 组装为逐行视图模型，计算相邻同提交分组起止、作者/日期仅分组首行显示、同提交任意位置保留短 SHA/背景色/左侧色条；`previousBlameAvailability` 对未提交行、boundary 行、无 previous 记录给出禁用原因。
   - `get_previous_blame_target` 接收当前 origin commit、porcelain `previous` oid、当前/旧路径与 `original_line_no`，读取两侧 blob 并校验大小、行数和行宽。Myers 差异计算设置 500 ms 截止时间。仅当行位于 `Equal` 区间且内容在两侧各出现一次时返回精确行（`exact=true`）。遇到重复行或 `Insert/Replace` 时返回上一版本近似位置（`exact=false`）并附带明确提示，前端不将其当作精确行高亮，只滚动到附近并展示提示；`Back` trail 保存 target/选中行/滚动位置以支持连续向前追溯与返回。
4. **缓存、刷新与取消**：
   - TanStack Query key 规范：`["repo", repoId, "fileHistory", startKind, startOid, path, workspaceId]`、历史 Blame `["repo", repoId, "blame", oid, path, optionsKey, forceLarge]`、工作区 Blame `["repo", repoId, "worktreeBlame", headOid, path, optionsKey, forceLarge]`（受 `refreshRepo` 与文件监听失效）、历史文件 `["repo", repoId, "historicalFile", oid, path, forceLarge]`、历史 Diff `["repo", repoId, "historicalDiff", oid, path, oldPath, parentIndex, forceLarge]`；历史内容/提交对象不可变使用长 staleTime，工作区版本随文件监听事件或 HEAD 变化刷新。
   - 前端通过 `AbortSignal` + `task_id` 调用 `cancel_git_task`；后端 AppState 保存 `watch::Sender<bool>` 注册表，将取消信号传入 `run_read_bounded`（Blame/历史 Diff）或 `select!` 取消首页等待并关闭会话。临时跳到提交详情时，已发出的后续分页请求继续写入缓存，避免重复消费游标。关闭历史工作区会结束分页会话；`get_file_blame`/历史 Diff 使用 `run_read_bounded`（Blame 64 MiB、Diff 64 MiB）防止无界 stdout；前端异步 Previous Revision 使用 `seq/repoId/targetKey` token 校验丢弃过期响应；关闭视图/仓库时清理查询缓存、终止会话与任务。
   - 视图切换使用 Zustand `workspace` 快照保存来源视图/选中提交/选中文件/Diff 模式、历史/Blame 滚动位置、选中的历史提交与 trail；`Show Commit` 将工作区移入 `suspended` 并保留 persist 历史会话与查询缓存，返回时恢复原选择与滚动；与冲突编辑未保存保护共用 `guardConflictLeave`，打开历史不卸载底层修改视图（保持冲突编辑状态）。
5. **大文件保护与只读保证**：
   - 默认阈值沿用 Diff：2 MiB / 20,000 行；新增单行 50,000 字节默认保护与硬上限 16 MiB / 200,000 行 / 1,000,000 字节/行；Blame 输出 64 MiB、历史 Diff 输出 64 MiB、stderr 1 MiB 均有界。超限默认返回带原因的 `LargeFile/Binary/NonUtf8/...` 结构化结果并允许用户确认强制加载（在硬上限内）；历史 Diff 超输出上限返回截断 FileDiff 并禁用确认按钮。工作区文件先 `symlink_metadata` 拒绝符号链接/目录/特殊文件，父路径经 canonicalize 校验不越出仓库，再按 hard cap 有界读取；历史文件/Blame 先 `gix` header 检查大小再决定是否读取 blob。
   - 所有历史/Blame/内容/Diff 操作只读：不 checkout、不修改索引/工作区/分支/引用，不持有每仓库写锁；集成测试对 HEAD、`git status --porcelain`、`git ls-files --stage`、工作区文件内容、refs 与 `.git/index` 字节做前后快照比较。
6. **性能验证结果（可复现 benchmark）**：
   - 运行 `cargo run --release -p tine-git --example bench_history` 在独立临时仓库生成 1,000 条 fast-import 单文件提交 + 4 次重命名 + 10,000 行文本 + 超过 2 MiB 文件。
   - 本次开发环境（Linux x86_64，release 构建，单次运行，实际数字随机器变化）结果：1,004 条历史（21 页 × 50）首屏 2.07 ms；后续页读取合计 10.37 ms，平均 0.52 ms/页，最大 0.62 ms；10,000 行历史 Blame 解析 10.33 ms；2,097,162 字节文件 Blame 保护检查 0.11 ms；2,162,688 字节文件历史内容保护检查 0.06 ms。前端历史列表与 Blame 均使用 TanStack Virtual 仅渲染视口行，历史 Diff 复用虚拟化 DiffViewer，历史文件使用 CodeMirror 6（惰性加载语法包与独立懒加载 chunk）。
7. **已知限制**：
   - 当前 Blame 入口拒绝文件名中的换行和回车。解析器通过 `gix::quote` 解码 Git 在 `filename` 与 `previous` 字段中使用的 C 风格转义；文件历史/内容/Diff 通过 NUL 分隔格式与 gix 路径查找可支持 Unix 换行文件名；Git 转义文件名因 `core.quotepath=false` + `-z` + 严格 UTF-8 校验可正确处理。
   - `git log --follow` 遵循 Git 原生重命名启发式（默认 -M 50%），复制记录不默认跨复制追踪，且 Git `--follow` 的默认历史简化可能省略部分合并提交；Previous Revision 对重写/新增行只提供带提示的近似版本定位，不声称精确行号；Shallow Clone boundary 行无 previous；工作区 Blame 仅支持已跟踪普通文本文件，Bare 仓库仅支持已提交版本只读浏览；`-C` 检测成本高需用户主动启用；大文件超过硬上限只能拒绝加载。
   - 本阶段不包含目录级/多文件历史聚合、任意提交间高级比较工作台、在线 PR/代码托管链接、编辑器功能或 M3 其他能力。

### 4.9 多仓库工作区、每仓库状态与后台挂起（M3 Part 1 实现）

M3 Part 1 已按本节落地，详细实现、配置格式、测试和实测数据见 [M3 Part 1 实现记录](m3-part1-workspaces.md)。

1. **前端状态分层**：
   - `uiStore` 保存 `openRepos`、`activeRepoId`、`RepoWorkspaceState`（按 `repoId` 索引）、标签运行指标和每仓库错误；每个仓库独立维护主视图、Graph scope/sort/search、选中提交、Graph 滚动/锚点、Changes 选择/滚动、提交草稿、Amend HEAD+分支快照、Diff 模式、Commit Detail 文件、Sidebar 展开/滚动和面板尺寸。
   - `historyStore` 按仓库保存当前/挂起的 File History/Blame 轻量导航快照；Session ID、分页 cursor、大对象和 `forceLarge` 标记在挂起时释放，切回时重新建立会话。
   - TanStack Query 的所有仓库数据包含 `repoId`；挂起时取消该仓库只读 Query 并移除 Graph/Diff/FileHistory/Blame/Historical/Conflict 等重查询缓存，不清空其他仓库或全局 Query Cache。
   - 只渲染激活仓库的 React 工作区；不通过隐藏挂载所有仓库组件来保留状态。
2. **后端生命周期**：
   - `RepoContext` 增加 Active/Suspended/Closed 状态、`closed` 标记、独立写锁、Rebase 运行时和同步任务元数据；`AppState` 统一管理 Graph/History Session、任务取消表和配置存储。
   - `set_active_repo` 在切换时只释放被挂起仓库的只读资源：Graph Session、File History Session 和只读任务；绝不在挂起或关闭时中止正在执行的 Git 写操作。
   - 批量关闭先尝试取得所有目标仓库的写锁；若有正在执行的写任务或等待中的 Rebase 编辑器，返回 `lockBusy` 并保留整批标签；暂停的可恢复 Git 操作只关闭 Tine Session，不修改磁盘上的 Git 操作。
   - 已关闭仓库的延迟结果通过 `closed` 标记、`repoId` 归属检查、前端 Query 移除和“仓库仍打开”事件校验被丢弃。
3. **单活文件监听与竞态**：
   - 全应用仍只保留一个递归工作区 watcher；前端激活时递增 `watchSeq`，后端只接受更大序列；替换时停止并 join 旧 watcher 后才启动新 watcher。
   - `repo://changed` 事件携带 `watchSeq`，前端同时校验激活仓库和序列，解决快速 A→B→A 时异步注册顺序导致的错误监听/旧事件串仓。
   - 切回仓库后主动补刷 status/overview/refs/graph/diff/rebaseState 等一次，不自动 Fetch 或执行写操作。
4. **配置持久化**：
   - 使用 Tauri `app_config_dir()/repos.json`（版本 1）：最近仓库、收藏与分组、`openTabs`/`activeTabPath`、`restoreWorkspace`、轻量 `workspaces` 快照和预留 `repoSettings.proxy`。
   - 使用临时文件 + `sync_all` + 原子 `rename`（Unix 额外目录 fsync）；后端互斥串行写入，前端 350ms 防抖与 single-flight 合并高频更新。
   - 损坏配置成功备份为 `repos.json.corrupt-*` 后才允许写入新配置。未来版本、读取失败或备份失败时保留原文件并停用自动保存；支持旧版本字段与 localStorage `tine:recent-repos:v1` 迁移；失效路径保留在最近/收藏中并在 UI 标记为不可用。
   - 不持久化运行时 repoId、Session ID、分页 cursor、完整 Diff/Blame/文件内容、提交草稿、冲突编辑内容或危险确认状态。
5. **快捷键、快速切换与保护**：
   - `Ctrl+K` 快速切换器合并已打开、收藏、最近仓库，支持关键词/路径搜索、方向键、Enter、Esc 和同名路径区分。
   - `Ctrl+Tab` / `Ctrl+Shift+Tab`、`Ctrl+W`、`Ctrl+1..9`、`Ctrl+K`、`Ctrl+O`；编辑框、CodeMirror、模态、右键菜单和 IME 组合状态下禁用全局快捷键；Linux WebKit 的 `ISO_Left_Tab` 兼容。
   - `conflictGuard` 扩展为批量检查：Close Others/Close Tabs to the Right/关闭应用先检查所有受影响仓库，取消时不关闭任何标签；关闭失败时冲突编辑器不卸载、编辑内容保留。

### 4.10 Submodule 子模块管理（M3 Part 3 实现）

详细架构、数据模型、安全保护、代理验证及实测结果见 [M3 Part 3 文档](m3-part3-submodules.md)。

1. **引擎与数据模型（`tine-git::submodule`）**：独立承载 `types / path / parse / proxy_resolve / discover / ops`；使用 `git ls-files --stage -z`、`git ls-tree -r -z HEAD`、`git config --null --list` 与 `porcelain=v2 -z` 结构化解析，保留 10 个独立状态标志与父 HEAD / Index / 子模块实际 HEAD 三个完整 OID。
2. **操作与安全边界**：显式区分 Init、Update to Recorded（强制 `checkout` 策略，禁止 `--force` 与自定义 `!` update 命令）、Update to Remote（支持 `branch = .`）、Sync URL（差异预览）、Add（原生暂存、无自动提交、拒绝明文 HTTP 凭据、失败不盲删）、Deinit 与 Remove（保护无关 `.gitmodules` 修改、脏工作区与未推送/孤立提交，保留 `.git/modules`）。`discard_files` 对 Index `160000` gitlink 一律拒绝。
3. **代理隔离与多仓库写锁**：子模块按“子模块独立覆盖 > 父仓库继承 > 跟随系统”解析代理（失效配置直接阻止），通过 `-c http.proxy=`、`-c remote.<remote>.proxy=`、`-c http.<url>.proxy=` 与移除代理/`NO_PROXY` 环境变量穿透内部 `clone`/`fetch` 子进程；`AppState::try_acquire_submodule_write_lease` 按 `repo_id` 稳定顺序锁定父仓库与重叠的已打开子模块标签并预订路径防止并发打开写入。
4. **前端与性能**：Sidebar 增加一级非递归 `Submodules` 分区与按需嵌套展开；详情/操作对话框使用 `React.lazy` 独立分包；Local Changes 渲染专用 `SubmoduleChangeView` 指针面板；打开独立标签前经 `verify_submodule_open_path` 防止未初始化目录向上发现成父仓库。

### 4.11 Worktree 工作树管理（M3 Part 4 实现）

详细架构、身份模型、锁设计、测试及实测结果见 [M3 Part 4 文档](m3-part4-worktrees.md)。

1. **引擎与身份模型（`tine-git::worktree`）**：独立承载 `types / parse / path / discover / ops`；通过 `rev-parse` 严格区分工作树根目录、独立 `git_dir` 与共享 `common_dir`（禁止按目录名拼接 `.git/worktrees/...`）。优先执行 `worktree list --porcelain -z` 并兼容 Git 2.30 回退至 `--porcelain`（含 C 转义还原与 CRLF 处理）；按上限 4 受控并发探测状态，`ignored` / 子模块 / 分离 HEAD 独有提交仅在详情与写入前按需深检。
2. **安全操作与快照校验**：支持 4 种创建模式（已有分支、`--no-track` 新分支、跟踪远程分支、Detached HEAD），取消/超时/失败均回收子进程且不盲删文件或分支；支持 Lock/Unlock（`--reason=` 防注入）、Move（官方 `git worktree move`）与 Safe Remove（禁止 `--force`、保留关联分支、独立检查 ignored 文件）及 Prune（`--dry-run --verbose` 预览与可选 `--expire now`）。所有写操作持有锁后重读并比对 SHA-256 `snapshotId`。
3. **共享仓库写锁与配置迁移**：`AppState` 维护按 canonical `common_dir` 索引的 `common_write_locks` 与统一 `busy_paths`（同时协调 `WorktreeWriteLease` 与 `SubmoduleWriteLease`）；`apply_ref_action` 使用 `try_acquire_common_ref_write_lease` 并在后端独立校验分支占用；`Move` / `Remove` 后分别经 `ConfigStore::migrate_repo_path`（不覆盖目标已有配置、保留未知字段、部分成功明确提示）与 `remove_stale_repo_path` 更新 `repos.json`。
4. **前端集成与跨工作树刷新**：`WorktreesSection` / `WorktreeDetailDialog` / `WorktreeDialogs` 均按需 `React.lazy` 分块；Branches 显示 `WT` 占用徽章、跳转入口与禁用态，Commit Graph 右键及详情页支持创建工作树；`refreshRelatedWorktrees` 仅刷新同 `commonDir` 的 Active 兄弟标签，对 Suspended 兄弟标签标记 `pendingRefresh`。

### 4.12 Git LFS 大文件管理（M3 Part 5 实现）

详细架构、数据模型、IPC、CLI 映射、代理验证及实测结果见 [M3 Part 5 文档](m3-part5-lfs.md)。

1. **可选外部依赖与核心模块（`tine-git::lfs`）**：按 `types / pointer / capability / attributes / discover / network / ops` 拆分。纯 Rust 指针解析器统一覆盖历史内容、Diff 元数据与冲突信息；环境探测解析 `git lfs version` / `env`、`git config --show-origin --show-scope --null`（`local`/`worktree`/`global`/`system`/`mixed`）、`pre-push` Hook、自定义 `lfs.storage` 与脱敏 Endpoint，并在未安装 `git-lfs` 时离线降级。
2. **安全操作与快照保护**：仓库级初始化拒绝 `--force` 与覆盖自定义/共享 Hook，支持 `--skip-repo` 并检测部分写入；追踪规则仅自动编辑根 `.gitattributes`（保护注释、无关属性及已有暂存/未暂存改动）；`renormalize` 使用 `--literal-pathspecs` 并阻止部分暂存与冲突。Fetch 不改工作区（无默认 `--all`）；Pull/Checkout 采用下载后二次快照校验并逐路径核验指针已替换且未恢复删除文件或覆盖本地修改。
3. **代理穿透、并发锁与脱敏**：复用 M3 Part 2 代理引擎并修复 `cli::network::sync_with_proxy`，使触发 `git-lfs` Hook 的 `push`/`pull`/`fetch` 同步注入 `http.<lfs_endpoint>.proxy` 与 origin 覆盖；通过 `LfsWriteLease`（`common_write_lock` → `lfs_storage_lock` → `repo write_lock`）与 `LfsTaskGuard` 协调并发、取消、空闲超时（60 s）与进程树回收，全面脱敏凭据与签名查询参数。
4. **前端集成与性能**：Sidebar 增加 `LfsSection`，按需懒加载 `LfsManagerDialog`（Overview / 虚拟化 Files / Tracking Rules / Activity）与 `LfsDialogs`；集成至 Local Changes、Diff Viewer（禁止 LFS 行/块 patch）、`HistoricalFileViewer`（只读下载至缓存）与 `ConflictResolutionView`。

### 4.13 全局设置中心与主题系统（M3 Part 6 实现）

详细架构、配置兼容策略、颜色审计、测试及桌面实测结果见 [M3 Part 6 文档](m3-part6-settings-theme.md)。

1. **配置与持久化（`src-tauri/src/settings.rs`）**：复用抽取自 `config.rs` 的共享 `atomic_write` 实现独立 `settings.json` 存储，与 `repos.json` 解耦；内置严格字段校验（主题枚举、字体安全字符与长度、UI 11–18px / 代码 10–24px）、顶层与嵌套未知字段 `#[serde(flatten)]` 保留、损坏配置自动备份（`settings.json.corrupt-*`）、未来版本只读保护以及 `client_seq` 单调防乱序机制。
2. **主题解析与原生同步**：Rust 启动阶段在 `window.set_theme` 覆盖前预先采集真实 OS 主题供前端对账，避免固定 Dark/Light 切回 System 时停留在覆盖主题；前端 `settingsStore` 与 `subscribeSystemTheme` 以引用计数监听 `prefers-color-scheme` 及 Tauri `onThemeChanged`（兼容 React StrictMode），并同步更新 `data-theme`、`color-scheme` 与 CSS Variables。
3. **语义化 Token 与 CodeMirror 动态适配**：基于 Tailwind CSS 4 `@theme inline` 与 `--tine-*` 变量建立明暗语义色板（覆盖基础层、交互状态、Git 状态、Diff、Blame 与 8 轨道提交图，满足 WCAG AA 对比度），完成全应用组件迁移；`ConflictPane` / `ConflictResultEditor` / `HistoricalFileViewer` 通过 CodeMirror 6 `Compartment` 就地重配置双主题与双套语法高亮，切换主题不丢失未保存内容、选区及撤销/重做历史。
4. **可配置排版与布局联动**：`settingsModel.ts` 提供跨平台 + CJK 回退字体预设，`layoutMetrics.ts` 为全部 5 个虚拟列表（CommitGraph、Diff、Blame、FileHistory、LFS Files）与 `GraphLaneCell` SVG 动态计算行高与列宽并调用 `virtualizer.measure()`；设置中心（`SettingsDialog`、`settingsRegistry.ts`）通过主窗口按钮、`WelcomeScreen` 与 `Ctrl/Cmd+,` 唤起，保留后续快捷键、国际化、Git、Diff、更新与诊断分类扩展点。

> 注：M3 Part 7 自定义快捷键体系与命令面板的详细架构、59 → 66 命令注册表、8 层优先级键盘分发与冲突检测规则见 [M3 Part 7 文档](m3-part7-shortcuts-command-palette.md)。

### 4.14 国际化与双语命令体系（M3 Part 8 实现）

详细架构、词典统计、双语检索与验证结果见 [M3 Part 8 文档](m3-part8-i18n.md)。

1. **零依赖类型安全框架（`src/i18n/**`）**：基于 `useSyncExternalStore` 提供 `useI18n` / `t` / `tForLocale`、安全 `{param}` 插值、StrictMode 安全系统语言监听（`attachSystemLanguageListener`）与 `document.documentElement.lang` 同步；支持 `system` / `en` / `zh-CN` 偏好及 `Intl` 区域化日期、相对时间、数字与字节格式化。
2. **5 大模块化双语词典**：`common`（142）、`core`（372）、`git`（1,289）、`commands`（312）与 `settings`（308）共 **2,423** 个唯一键，编译期与单测确保 100% 键名与占位符一致；全应用壳层、9 大设置面板与全部 10 个 Git 业务目录（45 个文件）均完成迁移并支持实时切换。
3. **双语 Command Palette 与 66 命令体系**：扩展至 **66** 个强类型命令（新增语言、Git、诊断与更新入口），在 `zh-CN` 词典保留中英文双语关键词，并在 `commandPaletteModel.ts` 中加入 CJK 标题紧凑匹配打分规则。

### 4.15 全局设置完善、Git 路径/身份、Diff 偏好与本地诊断（M3 Part 9 实现）

详细架构、Schema 契约、安全边界与测试记录见 [M3 Part 9 文档](m3-part9-settings-diagnostics.md)。

1. **7 分区并发 `settings.json` 与 9 分类设置中心**：在保持 `version = 1`、未知字段保留、原子写入与共享单调 `clientSeq` 的基础上，新增 `language` / `general` / `git` / `diff` / `updates` 5 个分区与 10 个 IPC 命令，前端 `settingsStore` 采用 7 分区单飞写队列；`settingsRegistry.ts` 与 `SettingsDialog.tsx` 启用全部 9 个设置面板。
2. **Git 路径发现与全局身份（`tine-git::cli` & `cli::identity`）**：按 `custom_git_path > 多项可执行 PATH > Windows Git for Windows` 发现 `git >= 2.30`，提供 `validate_git_path`、`WelcomeScreen` 引导卡以及仅读写全局配置的 `get_global_git_identity` / `set_global_git_identity`（严禁触碰仓库 `.git/config`）。
3. **Diff 偏好与只读安全锁**：支持 `contextLines`（`1..=20`）、`ignoreWhitespace`（`-w`）与 `wordWrap`（虚拟列表动态测量），贯穿工作区与历史 Diff；启用 `ignoreWhitespace` 时后端置 `patchId = None` 且 `apply_selection` 显式拒绝写入，前端同步禁用行/块级暂存并展示警示；`confirmBeforeDiscard` 联动整文件与行/块级丢弃。
4. **本地滚动日志与脱敏诊断（`src-tauri/src/logging.rs` & `diagnostics.rs`）**：使用 `tracing-appender` 落盘每日滚动日志（`app_log_dir()`，最多保留 7 份，零遥测），提供 `get_diagnostics_info`、`open_log_directory` 与原子写入的 `export_diagnostic_bundle`（拒绝符号链接与非普通文件，全面脱敏凭据与 POSIX/Windows 主目录路径，包含脱敏摘要、最近 100 条 Command Log 与 `<= 256 KiB` 最新日志尾）。

### 4.16 自动更新、多平台发布与 v1.0.0 打包（M3 Part 10 实现）

详细架构、打包审计、CI 流水线与 v1.0.0 验证结果见 [M3 Part 10 文档](m3-part10-release-v1.md) 及 [维护者发布指南](release-guide.md)。

1. **应用内自动更新（`src-tauri/src/updater.rs` & `UpdatesPanel.tsx`）**：集成 `tauri-plugin-updater` 与 `semver`，通过 `get_updater_config_status`、`check_for_updates`、`cancel_update`、`download_update` 与 `install_update` 分阶段检查、下载和安装。启动时按通道检查更新并尊重跳过版本。安装前核对版本、通道和检查 ID，确认没有未保存的冲突编辑或忙碌的仓库。未配置 `pubkey` 时优雅降级为 `unconfigured`，确保本地无密钥打包正常。
2. **多平台打包元数据与图标**：在 `src-tauri/tauri.conf.json` 中补齐发布者（`ghost0211`）、分类、许可证、Linux DEB/AppImage、Windows WebView2/NSIS/WiX（固定 `upgradeCode`）与 macOS 最小系统版本/Hardened Runtime，并补充 `src-tauri/icons/icon.icns`；同步提升全仓版本至 `1.0.0`。
3. **CI 多平台发布流水线（`.github/workflows/release.yml`）**：串联 `verify`（多清单版本校验 + 前端/Rust 全量门禁 + 隔离 dry-run 草稿或清理旧资产的草稿复用）、4 路并行 `build` 矩阵（Linux `ubuntu-22.04`、Windows `windows-latest`、macOS `aarch64` & `x86_64`，`tauri-apps/tauri-action@v1` + 动态 `--config` 签名切换）与 `publish`（核对标签提交与各平台产物，生成 `SHA256SUMS.txt`，启用签名时统一生成含发行说明的 `latest.json`）。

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
│        ├─ history/              # 文件历史会话、Blame、历史内容与只读历史 Diff
│        ├─ parse/                # status v2 / diff / blame porcelain / file_history / rebase-todo 解析器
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
│     ├─ config.rs                # repos.json 原子写配置管理
│     ├─ settings.rs              # settings.json 7 分区原子持久化
│     ├─ logging.rs               # tracing-appender 本地 7 日滚动日志
│     ├─ diagnostics.rs           # 脱敏诊断包导出与路径/凭据脱敏
│     └─ updater.rs               # tauri-plugin-updater 通道校验与进度更新
├─ src/                           # React 前端
│  ├─ app/                        # 路由、多标签壳层、全局命令分发、错误边界
│  ├─ commands/                   # 66 个命令注册表、8 层上下文优先级与快捷键分发
│  ├─ i18n/                       # 零依赖类型安全 EN / zh-CN 框架与 5 命名空间词典
│  ├─ features/
│  │  ├─ commands/                # Command Palette 双语可搜索命令面板
│  │  ├─ settings/                # 全局设置中心（全部 9 大分类面板）
│  │  ├─ graph/                   # 提交图 Canvas/SVG + 虚拟滚动 + 键盘导航
│  │  ├─ changes/                 # 工作区/暂存区双列表 + 提交面板
│  │  ├─ diff/                    # 虚拟化 Diff + 行/块级暂存与偏好交互
│  │  ├─ branches/                # 分支/远程/标签/Stash 侧边栏树
│  │  ├─ rebase/                  # 交互式 Rebase 编排界面
│  │  ├─ conflict/                # 三方冲突合并视图（CodeMirror 6）
│  │  ├─ history/                 # Blame / 单文件历史
│  │  └─ command-log/             # Git 命令日志抽屉
│  ├─ components/                 # 通用 UI 基础组件
│  ├─ stores/                     # Zustand stores
│  └─ lib/                        # IPC 绑定、QueryClient、区域格式化与设置模型
├─ .github/workflows/             # ci.yml（PR 检查）与 release.yml（多平台发布矩阵）
├─ CHANGELOG.md                   # Keep-a-Changelog 发行记录
└─ docs/
   ├─ technical-proposal.md       # 本文档
   └─ release-guide.md            # 维护者版本、签名与发布指南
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

- [M2 综合验收记录与复现步骤](m2-acceptance.md)
- M3 Parts 1–10 实现与验证记录：[Part 1 工作区](m3-part1-workspaces.md) · [Part 2 代理](m3-part2-proxy.md) · [Part 3 Submodules](m3-part3-submodules.md) · [Part 4 Worktrees](m3-part4-worktrees.md) · [Part 5 Git LFS](m3-part5-lfs.md) · [Part 6 主题与设置](m3-part6-settings-theme.md) · [Part 7 快捷键与命令面板](m3-part7-shortcuts-command-palette.md) · [Part 8 i18n](m3-part8-i18n.md) · [Part 9 设置与诊断](m3-part9-settings-diagnostics.md) · [Part 10 自动更新与 v1.0.0 发布](m3-part10-release-v1.md)

| 阶段 | 状态 | 核心范围 | 验收标准（Definition of Done） |
|---|---|---|---|
| **M0 原型与风险验证** | 已完成 | Workspace 脚手架、`tine-git` 骨架、Git 环境检测、`open_repo`、`get_status`、`get_graph_page`、最小提交图与文件状态界面 | 1. Linux 与 Windows 均可编译运行；<br/>2. 100k 提交仓库首屏 < 1s，翻页连线无断裂错位；<br/>3. `tine-git` 含首批单测与 CI 通过。 |
| **M1 日常可用** | 已完成 | 整文件暂存/取消暂存/丢弃、Commit/Amend、分支/标签/Remote CRUD、Fetch/Pull/Push（含进度与取消）、结构化 Diff 视图、Stash、文件监听、Command Log | 开发者可在日常开发中替代 80% 终端操作；后台刷新不触发 `index.lock` 冲突；报错可一键复制完整命令与 stderr。 |
| **M2 对标 Fork 核心卖点** | 已完成 | 行/块级暂存与丢弃、交互式 Rebase（拖拽编排 + 暂停恢复）、三方冲突合并视图（CodeMirror 6）、Cherry-pick / Revert、Blame 与单文件历史 | 行级暂存通过 CRLF/无换行符等全套边界集成测试；可在 UI 完整走完含冲突的 `rebase -i` 闭环。 |
| **M3 打磨与 1.0 发布** | 已完成（v1.0.0） | 多标签多仓库与后台挂起、每仓库代理、Submodule / Worktree / LFS 管理、主题与 9 分类设置中心、66 命令与快捷键体系、EN/zh-CN i18n、Git 路径/身份与 Diff 偏好、本地滚动日志与脱敏诊断、自动更新、多平台安装包与发行文档 | 580 项前后端自动化测试全绿（243 Vitest + 337 Rust）、`Tine_1.0.0_amd64.deb`（11.75 MiB）真实 Xvfb 桌面 A–F 全场景与 0 残留进程验收通过、多平台发布流水线与发行文档完备。 |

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
