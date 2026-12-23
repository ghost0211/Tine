# Tine M3 Part 3：Submodule 子模块管理

> 完成日期：2026-12-23<br>
> 基线：`d27ed05`（M3 Part 2 每仓库独立代理配置完成）<br>
> 范围：仅 M3 Part 3。Worktree 管理 UI、Git LFS、Subtree、子模块冲突可视化合并工具、自动提交、自动递归 Push、自动清理 `.git/modules`、内置 SSH/NTLM 代理、设置中心、主题、i18n 与自动更新不在本阶段范围内。

## 1. 功能范围

- 查看当前仓库的一级子模块列表，并按需懒加载展开已初始化的嵌套子模块。
- 使用可组合的独立状态标记区分未初始化、已初始化、正常、提交偏移、已修改、未跟踪、冲突、目录缺失、配置无效与不可用，不把多种状态压缩为单一枚举。
- 严格区分并展示父仓库 **HEAD Gitlink**、父仓库 **Index Gitlink** 与子模块**实际 HEAD** 三个完整 OID（UI 显示短 SHA 并支持复制完整值）。
- 支持单个子模块 **Init（仅注册配置）**、**Init & Update / Update to Recorded（检出父仓库 Index 记录提交）**、**Update to Remote（按跟踪分支 / `branch = .` / 默认 `origin/HEAD` 更新）**、**Sync URL（含差异预览与可选递归）**、**Add（含表单校验、进度、取消与失败现场提示）**、**Deinit**、**Remove** 及批量 **Init & Update**。
- 支持将已初始化且拥有独立有效 Git 仓库的子模块作为独立仓库标签打开，复用 M3 Part 1 `openRepo` 去重与工作区隔离机制。
- 在 **Local Changes** 中集成子模块 Gitlink 变更摘要视图，支持暂存/取消暂存提交指针，禁止行/块级暂存、文本编辑和普通文件 Discard。
- 复用 M3 Part 2 代理机制实现子进程级代理隔离、继承与独立覆盖，以及全链路凭据脱敏。
- 提供基于路径预订与稳定锁顺序的父子仓库无死锁写锁保护、过期快照校验、异步进度流、取消、超时与进程树回收。

## 2. 架构与数据流

```mermaid
flowchart LR
    UI["Sidebar / SubmodulesSection<br/>SubmoduleDetailDialog / SubmoduleDialogs<br/>ChangesPanel / SubmoduleChangeView"] -->|"invoke + Channel"| CMD["src-tauri::commands::submodule"]
    CMD --> LEASE["AppState::try_acquire_submodule_write_lease<br/>稳定顺序写锁 + 路径预订"]
    CMD --> CFG["ConfigStore::submodule_proxy_snapshot<br/>(repos.json)"]
    CMD --> CORE["tine-git::submodule<br/>path / parse / proxy_resolve / discover / ops"]
    CORE --> CLI["系统 Git CLI<br/>独立 argv / -z / -- / ./<br/>复用 spawn_network_command 进程树回收与进度解析"]
    CORE --> PROXY["每子进程代理注入<br/>http.proxy / remote.<r>.proxy / http.<url>.proxy<br/>env_remove(HTTP(S)_PROXY / ALL_PROXY / NO_PROXY)"]
```

- **Rust 引擎层（`crates/tine-git/src/submodule/`）**：
  - `types.rs`：组合状态标记、代理来源、动作可用性矩阵、快照、详情、同步预览、批量结果与进度事件模型。
  - `path.rs`：路径/名称/URL/分支校验、符号链接与 `.gitmodules` 逃逸检测、Windows 盘符/UNC/8.3 `.git` 别名防护、`ext::`/`fd::` 远程 helper 拒绝、相对 URL 解析及保留 SSH 用户名的脱敏显示。
  - `parse.rs`：NUL 分隔解析器（`git config --null --list`、`git ls-files --stage -z`、`git ls-tree -r -z HEAD`、`gitfile` 指针解析、自定义 `!` 更新命令识别）。
  - `proxy_resolve.rs`：代理优先级决策与子模块子进程级参数/环境变量注入计划。
  - `discover.rs`：只读发现（一级非递归）、嵌套按需展开（深度上限 8、数量上限 128、canonical `git_dir` 环检测）、受控并发探针（上限 4）、三方 OID 计算、脏工作区/冲突/进行中操作/本地提交安全检查、快照生成与 Sync 预览。
  - `ops.rs`：Init、Update、Update to Remote、Sync、受控逐模块 Batch Update、Add、Deinit 与 Remove；复用 `cli::network::{spawn_network_command, read_progress, classify_network_error}`。
- **状态与 IPC 层**：
  - `crates/tine-git/src/parse/status_v2.rs` 与 `types.rs`：保留原有 `is_submodule` 标记并解析 porcelain v2 的 `S<c><m><u>`、`head_oid` 和 `index_oid`。
  - `crates/tine-git/src/cli/write.rs`：`discard_files` 增加 Index gitlink (`160000`) 检查，即使子模块目录被外部删除也会拒绝普通 Discard。
  - `src-tauri/src/state.rs`：`busy_submodule_paths` 与 `SubmoduleWriteLease`。
  - `src-tauri/src/config.rs`：`explicit_repo_proxy_entry` 与 `submodule_proxy_snapshot`。
  - `src-tauri/src/commands/submodule.rs`：12 个薄命令，含 `verify_submodule_open_path` 与 `cancel_submodule_task`。
- **前端层**：
  - `src/lib/submoduleModel.ts`：状态徽章组合、OID 格式化、URL 脱敏、代理来源文案、表单校验、批量结果汇总与异步 Token 校验。
  - `src/features/submodules/SubmodulesSection.tsx`：Sidebar 可折叠 `Submodules` 分区、懒加载嵌套展开、右键菜单、 scoped 进度条与取消。
  - `src/features/submodules/SubmoduleDetailDialog.tsx` 与 `SubmoduleDialogs.tsx`：均通过 `React.lazy` 拆分独立 chunk。
  - `src/features/changes/SubmoduleChangeView.tsx`：集成于 `ChangesPanel.tsx`，专门呈现 gitlink 指针变更。

## 3. Rust 数据模型

- `SubmoduleStateFlags` 保留 10 个独立布尔字段：`uninitialized`、`initialized`、`clean`、`commitChanged`、`modified`、`untracked`、`conflicted`、`missing`、`invalidConfiguration`、`unavailable`，允许任意合法组合（例如 `commitChanged + modified + untracked`）。
- `SubmoduleEntry` 保存名称、相对路径、`parentChain`、脱敏后的声明 URL 与有效 URL、跟踪分支、初始化/检出/有效仓库/gitfile 标记、三个完整 OID、当前分支/Detached HEAD、子模块内变更标记、父仓库 gitlink 冲突、嵌套指示器、自定义更新命令警告、进行中操作、`unavailableReason`、`hasInvalidUtf8`、代理策略与动作可用性矩阵。
- `SubmoduleDetail` 额外提供解析后的有效传输 URL、默认 remote 与分支（含 `branch = .` 说明）、`.gitmodules` 状态、分离 HEAD 独有提交与未推送本地提交标志、安全警告、完整 `SubmoduleSnapshot` 与各类变更计数。

## 4. 发现、解析与三种 Gitlink OID

- **结构化只读命令**：综合使用 `git ls-files --stage -z`、`git ls-tree -r -z HEAD`（跳过 Unborn HEAD）、`git config --file .gitmodules --null --list`（先做非符号链接校验，损坏时不崩溃）、`git config --local --null --list` 与 `git status --porcelain=v2 -z`。
- **合并三类来源**：同时合并 `.gitmodules`、Index gitlink 与 HEAD gitlink，因此不会漏掉缺失 `.gitmodules` 的 gitlink、删除 gitlink 后的孤立 `.gitmodules` 项、外部删除目录或名称与路径不一致的模块。
- **不误认父仓库**：仅在确认 `<sub_dir>/.git` 为常规目录或合法 `gitdir:` 文件（非符号链接）且 `git rev-parse --show-toplevel` 等于规范化 `<sub_dir>`、`--absolute-git-dir` 不等于父仓库 `git_dir`/`commondir` 后，才认为存在有效子模块仓库；支持普通仓库与 linked worktree。
- **非 UTF-8 安全降级**：配置或路径含非法 UTF-8 时仅作有损展示并标记 `hasInvalidUtf8 = true`，禁止一切写操作与独立标签打开。
- **三种 OID 语义**：
  1. `headOid`：父仓库 `HEAD` 树中记录的 gitlink。
  2. `indexOid`：父仓库暂存区（Index stage 0）记录的 gitlink，也是普通 Update 的默认检出目标。
  3. `actualHeadOid`：子模块工作区当前真实的 `HEAD`。

## 5. Git 命令与操作语义

| 操作 | 核心语义 | 安全限制 |
| --- | --- | --- |
| **Init** | `git submodule init -- <path>`，仅把 URL 注册到 `.git/config` | 不克隆、不 fetch、不检出文件；UI 明确区分仅注册配置与 Init & Update |
| **Update / Init & Update** | 未检出时执行 `git -c submodule.<name>.update=checkout submodule update [--init] --checkout --progress -- <path>`；已检出时按需 fetch，仅在目标提交不同时执行 `git checkout --detach <index_oid>` | 目标为父仓库 Index Gitlink；禁用 `--force`；忽略并警告自定义 `!` update 命令；检测脏工作区、未跟踪、冲突、进行中操作与孤立分离提交 |
| **Update to Remote** | 按本地/声明 `branch`（`.` 解析为父仓库当前分支；未配置使用 `refs/remotes/<remote>/HEAD`）执行带代理 fetch，仅在目标提交不同时执行 `git checkout --detach <target_oid>` | 与普通 Update 明确区分；父仓库仅呈现未暂存 gitlink 变更，不自动提交；Detached/Unborn 父仓库下拒绝 `branch = .` |
| **Sync URL** | 预览当前/目标脱敏 URL 差异后逐模块执行 `git submodule sync -- <path>` | 正确解析相对 URL；不修改代理配置或无关配置；可选递归并防环 |
| **Add** | `git submodule add [--name <name>] [-b <branch>] -- <url> <path>` | 保持 `.gitmodules` + gitlink 原生暂存且不自动提交；拒绝已有非空目录、已追踪路径、重名/冲突路径、明文 HTTP(S) 凭据与仓库根以 `-` 开头的路径（规避 Git 2.43 内部 `git add` 未加 `--` 的缺陷，子目录如 `libs/-dash` 与 `-dash-name` 正常支持）；失败/取消后不盲删目录并给出恢复提示 |
| **Deinit** | `git submodule deinit -- <path>` | 禁用 `--force`；明确确认工作区文件会被清除而 `.gitmodules`、gitlink 与 `.git/modules/<name>` 保留；脏/未跟踪/冲突/孤立提交/已打开独立标签均阻止 |
| **Remove** | 有 Index gitlink 时执行 `git rm -- <path>`；仅孤立 `.gitmodules` 项时执行 `git config --file .gitmodules --remove-section` 并暂存 | 与 Deinit 明确区分；保护未暂存的 `.gitmodules` 修改、脏工作区、未跟踪、冲突、孤立分离提交与未推送本地提交；已打开独立标签时拒绝；不自动提交、不删除 `.git/modules/<name>` |

## 6. 用户数据保护与过期快照

- 执行带详情快照的单项操作前重新计算 `SubmoduleSnapshot`（仓库身份、路径、名称、父 HEAD/分支、子模块当前分支、三方 OID、URL 摘要、`configuredBranch`、`.gitmodules` 摘要、初始化/检出状态、暂存/未暂存/未跟踪/冲突与进行中操作），与预览不一致时返回 `staleSnapshot`。
- 已检出的子模块在 fetch 后、切换提交前再次校验快照。检出时使用 `--no-overwrite-ignore`，避免覆盖被忽略的文件。
- Deinit 和 Remove 在写入前额外检查被忽略的文件。存在这类文件、已初始化的嵌套子模块或无法识别的非空工作目录时拒绝清理。
- Sync URL 预览与执行共用 `parentChain` 定位父仓库。取得写锁后重新计算预览，逐项核对 `expectedSnapshots`，过期请求返回 `staleSnapshot`。
- 涉及本地独有提交保护：
  - **Update / Update to Remote / Deinit**：若子模块处于 Detached HEAD 且 `actualHeadOid` 不被任何本地分支、远程跟踪分支或标签包含，则阻止操作。
  - **Remove**：除上述检查外，若存在未推送到任何远程跟踪分支的本地提交（或在无远程跟踪引用时与父仓库 `HEAD` gitlink 不一致），则拒绝移除；详情界面同样直接禁用对应按钮并展示原因。
- `git rm -- <path>` 在 `.gitmodules` 存在未暂存修改时拒绝执行，存在已暂存的其他子模块修改时仅删除目标小节并完整保留无关编辑。
- Local Changes 中的子模块条目禁用 Discard；后端 `discard_files` 对 Index 中的 `160000` 条目一律拒绝（包括目录已被删除的情况）。

## 7. 并发写锁与生命周期

- `AppState::try_acquire_submodule_write_lease` 在短暂持有 `open_lock` 时：
  1. 检查目标路径是否与 `busy_submodule_paths` 中已有操作重叠；
  2. 收集父仓库与所有工作区路径重叠（相等或为后代）的已打开子模块 `RepoContext`；
  3. 对 `remove` / `deinit` 若发现子模块或其后代已在独立标签中打开则拒绝操作；
  4. 按 `repo_id` 稳定排序后逐一 `try_lock_owned()`，任一失败立即全部释放并返回 `lockBusy`；
  5. 租约持有期间把目标路径写入 `busy_submodule_paths`，阻止 `open_repo` 在操作中途打开同一路径产生独立写入通道（已打开的父仓库标签本身仍可切回激活）；
  6. 租约释放后自动移除路径预订并释放全部写锁。
- 持有租约期间，`close_repo` / `close_repos` / `check_exit` 自动拒绝关闭父仓库或受影响的已打开子模块标签。
- 耗时网络操作通过 `register_task_for_repo` + `cancel_submodule_task(repo_id, task_id)` 绑定所属仓库，支持进度事件（携带 `repoId`）、主动取消、120s 超时与 Unix `ProcessGroup` / Windows `JobObject` + `KillOnDrop` 进程树回收。

## 8. 嵌套模块与批量操作

- 默认仅扫描一级子模块；若已初始化子模块存在非空常规 `.gitmodules` 文件，仅标记 `hasNestedSubmodules = true`，用户点击展开时再按需调用 `list_nested_submodules`。
- 递归 `batch_update_submodules` 与 `sync_submodules` 均采用受控逐模块遍历（最大深度 8、最大数量 128、canonical `git_dir` 环检测），绝不直接向 Git 传不受控制的 `--recursive` 参数绕过安全检查与代理隔离。
- 批量结果 `SubmoduleBatchResult` 逐项记录 `succeeded` / `failed` / `skipped` / `cancelled`，只要存在失败或取消，`allSucceeded` 即为 `false`，且已完成的操作不会盲目回滚。

## 9. 与 M3 Part 2 代理系统集成与隔离

- 优先级：
  1. 子模块规范化路径在 `repos.json` 中存在显式 `proxy` 配置 → 使用子模块自身配置（`SubmoduleOverride`）；
  2. 子模块未配置独立覆盖 → 继承父仓库代理配置（`InheritedParent`）；
  3. 父仓库亦为 `FollowSystem` → 保持 Git 原有网络行为；
  4. 独立子模块标签直接执行 Fetch/Pull/Push → 继续使用其自身仓库代理配置。
- 若子模块或（在无覆盖时的）父仓库存在无效/不可读代理配置，HTTP(S) 操作直接失败阻止，禁止静默回退到其他网络路径。
- 对相对 URL 先基于父仓库默认 remote 展开，再通过无网络的 `git ls-remote --get-url -- <url>` 展开 `insteadOf` 后判断实际传输协议；仅 HTTP(S) 注入代理参数。
- 经真实 Git 2.43.0 与本地 `git http-backend` 验证：向网络子进程传入 `-c http.proxy=<val>`、`-c remote.<remote>.proxy=<val>`、`-c remote.origin.proxy=<val>`（非 origin 时）及 `-c http.<effective_url>.proxy=<val>` 并移除 `HTTP_PROXY`/`HTTPS_PROXY`/`http_proxy`/`https_proxy`/`ALL_PROXY`/`all_proxy`/`NO_PROXY`/`no_proxy`，可穿透 `git submodule add` / `update --init` / `update --remote` 内部启动的子进程，可靠覆盖全局 `http.proxy`、`http.<url>.proxy`、`remote.origin.proxy`、`HTTP_PROXY` 及 `NO_PROXY`，且不修改全局或仓库 `.git/config`，不全局设置 `protocol.file.allow=always`。

## 10. 凭据脱敏与安全边界

- 复用 `tine_git::cli::proxy::redact_text` 与前端 `redactSensitiveText`，所有列表、详情、Sync 预览、命令日志、进度事件、错误与诊断输出均脱敏 URL 密码、查询参数/片段、Authorization/Proxy-Authorization 头与 `Bearer`/`Basic` 令牌。
- 保留正常 SSH 用户名用法（如 `git@github.com:org/repo.git`、`ssh://git@host/org/repo.git`），同时拒绝在 HTTP(S) URL 和带密码 SSH URL 中嵌入凭据。
- 所有 Git 调用使用独立 argv，不使用 shell 拼接；拒绝路径穿越、绝对路径、Windows 盘符/UNC/反斜杠、`.git` 段落（含大小写及尾部点/空格变体）、符号链接逃逸与危险远程 helper（`ext::`、`fd::`）。

## 11. 独立标签打开、性能与刷新策略

- **Open in New Tab** 先调用 `verify_submodule_open_path` 严格确认子模块已检出且指向独立于父仓库的 Git 仓库，再复用 `App.tsx` 的 `requestOpenPath` → `openRepo` 去重与未保存冲突保护，防止未初始化目录被 Git 向上发现成父仓库。
- 无子模块仓库仅执行轻量级本地检查；12 个子模块通过 `buffered(4)` 受控并发探针读取一级列表，不为每个子模块额外注册常驻 watcher；`submoduleDetail` 在标签挂起时随重查询一起释放。
- 子模块操作后同步刷新父仓库及所有路径匹配的已打开子模块标签；外部修改子模块 HEAD 或 `.gitmodules` 后可通过 focus/F5 立即刷新识别。

## 12. 初次交付的自动化测试结果（复验见第 16 节）

环境：Linux x86_64、Git 2.43.0、Rust stable、Node.js + pnpm + Vitest。

基线：`d27ed05`（Linux Rust 228、Windows Rust 224、前端 129）。

| 检查项 | 结果 |
| --- | --- |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | 通过（零告警） |
| `NO_PROXY='*' no_proxy='*' cargo test --workspace --locked`（默认 Git 配置） | **250 项通过**（+22） |
| `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=true NO_PROXY='*' no_proxy='*' cargo test --workspace --locked` | **250 项通过** |
| `cargo build --workspace --locked` | 通过 |
| `pnpm typecheck` | 通过 |
| `pnpm test` | **21 个测试文件，136 项通过**（+7） |
| `pnpm build` | 通过（`SubmoduleDetailDialog` 13.60 kB / gzip 3.56 kB；`SubmoduleDialogs` 20.14 kB / gzip 5.31 kB） |
| `pnpm tauri build --bundles deb` | 通过（`Tine_0.1.0_amd64.deb`，8.56 MiB） |
| `git diff --check` | 通过 |

Rust 测试明细：`tine_lib` 29（新增 `submodule_write_lease` 1 项）、`tine_git` lib 85（新增 submodule 单元 9 项）、`commit_operation` 28、`conflict` 32、`history` 16、`integration` 25、`proxy_network` 6、`rebase` 17、`submodule` 10（新建，覆盖全生命周期/三方 OID/脏与本地提交保护/过期快照/嵌套懒加载与部分失败/`branch = .`/linked worktree/损坏与缺失 `.gitmodules`/冲突/缺失目录/相对 URL 与脱敏/中文空格方括号与子目录前导 `-`）、`submodule_proxy` 2（新建，共享 `tests/common/mod.rs` 夹具，覆盖代理继承/覆盖/直连父+代理子/多代理批量/无效配置阻止/407/超时/取消/环境与全局 `http.<url>.proxy`+`NO_PROXY` 覆盖且零污染）。

## 13. 桌面端实际验证（Linux Xvfb）

使用 release 二进制（`target/release/tine`）在 `xvfb-run` + `dbus-run-session` + 隔离 `XDG_CONFIG_HOME` + 临时 Git 仓库 + 本地 `git http-backend` + 本地转发代理下进行真实桌面交互与截图核对（共 4 轮）：

| 场景 | 结果 |
| --- | --- |
| 打开无子模块仓库（`repo-empty`） | 通过：`SUBMODULES 0 / None`，与 `repo-subs` 切换完全隔离 |
| 打开含 12 个子模块仓库（含嵌套、未初始化、脏、自定义名与中文路径） | 通过：正确显示状态点、短 SHA、`custom-four libs/模块 04` 与嵌套展开箭头；空闲 RSS 约 183 MiB、27 线程、0 个常驻 git 子进程 |
| 懒加载展开嵌套子模块 `libs/sub-01` | 通过：展开显示 `inner/leaf`（未初始化） |
| 查看 `SubmoduleDetailDialog`（正常/提交偏移/未初始化/脏/960×640） | 通过：完整展示三方 OID、声明/有效 URL、分支、代理来源与动作禁用状态；未推送提交时 `Remove…` 已即时禁用；960×640 下无裁切，内部可滚动且 Close 固定 |
| `Init & Update` 未初始化子模块 `libs/sub-02` | 通过：弹窗确认后提示成功，状态变为 `Clean gitfile`，工作区 `README.md` 恢复检出（因保留了 `.git/modules/libs/sub-02` 本地缓存，Git 直接本地检出未产生多余网络请求） |
| 独立标签打开 `libs/sub-01` | 通过：打开第 3 个独立标签 `sub-01 main`，显示自身历史（`bump sub-01`）、`Push 1`、自身 `Net` 徽章与自身 `SUBMODULES 1`（`inner/leaf`） |
| Local Changes 查看与暂存/取消暂存 Gitlink | 通过：显示 `Submodule: libs/sub-01`、`gitlink 160000` 与三个指针；点击 `Stage Pointer` → `M  libs/sub-01`，点击 `Unstage Pointer` → ` M libs/sub-01`；`libs/sub-03` 未受影响 |
| 脏子模块 `libs/sub-03` 数据保护 | 通过：显示 `Modified` + `Untracked`、`Unstaged: 1`、`Untracked: 1`，且 `Update` / `Update to Remote` / `Deinit` / `Remove` 均禁用 |
| `Add Submodule` 与 `Sync All URLs` 对话框 | 通过：完整渲染输入校验说明、实时 URL 差异预览（`libs/sub-02` 标记 `Will update`） |
| 外部 Git 提交（`libs/sub-05`）后按 `F5` | 通过：Sidebar 状态点变为琥珀色并更新 SHA，Local Changes 出现 `libs/sub-05 SUB` |
| 关闭全部 3 个标签（`Ctrl+W` ×3） | 通过：回到欢迎页，RSS 约 184 MiB、24 线程、0 个 git 子进程 |

**初次交付时未覆盖的场景（复验见第 16 节）**
- 未在桌面 UI 中点击触发 `Update to Remote`、真实 `Add` 克隆与挂起代理进度条/取消截图留影（对应代理继承、多代理隔离、407、超时与取消均已由真实 `git http-backend` + `MockProxyServer` 的 `submodule_proxy` 集成测试覆盖）。
- 未在 Windows 或 macOS 真机桌面实测界面、`JobObject` 与 `CREATE_NO_WINDOW`。
- 未在远程 Windows CI 上运行本次新增测试（Windows Rust 测试数量需以推送后 CI 结果为准）。
- 未连接真实 GitHub、GitLab、TFS 或企业 NTLM 代理进行联调。
- 未在 Git 2.30 实机上复测（仅通过 `-c` 参数兼容设计）。

## 14. 跨平台兼容性

- 仅通过 `-c` 注入子进程代理与 `submodule.<name>.update=checkout`，不依赖 Git 2.31 的 `GIT_CONFIG_COUNT`。
- 路径规范化沿用 `simplify_path_key`（Windows 移除 `\\?\` 并保留 `\\server\share` UNC）；校验层显式拒绝反斜杠、Windows 盘符、UNC、冒号与 `.git.` 等别名绕过。
- `PROXY_ENV_VARS` 同时覆盖大小写环境变量；子进程回收复用 `process_wrap`（Unix `ProcessGroup` / Windows `CreationFlags(0x0800_0000)` + `JobObject`）。

## 15. 已知限制与后续建议

- Git 2.43 的 `git submodule add` 内部调用 `git add` 时未插入 `--`，因此仓库根目录以 `-` 开头的路径在 Add 时会被提前拒绝（子目录如 `libs/-dash` 和 `--name -dash-name` 正常支持）；已存在的此类子模块在读取与常规操作中仍可安全处理。
- `Remove` 不自动删除 `.git/modules/<name>` 下的对象库，以防误删历史或未推送数据；用户需在确认无需保留后自行清理。
- `UpdateSubmoduleDialog` 当前从 `SubmoduleDetailDialog` 触发时会以两层原生 `<dialog>` 叠加显示；后续可按需改为单层切换视图以进一步减少视觉层级。
- 暂不支持子模块冲突的完整可视化合并工具、自动提交父仓库变更、自动递归 Push、Worktree 管理 UI 或 Git LFS 管理。
- `src-tauri/src/commands/submodule.rs` 对单次网络操作默认设置 120s 超时；后续可按需提供可配置超时或远程分支选择器。

## 16. 2026-12-23 独立复验

在 Linux x86_64、Git 2.43.0 上使用临时仓库和隔离的桌面配置。复验基于 `fed5c31` 与 `105e7c9`，包含本次修复。

| 场景 | 结果 |
| --- | --- |
| 本地数据保护 | 修复前复现了 Deinit 删除忽略文件、无须更新时分支变为 detached HEAD。新增回归测试覆盖这两项、异常非空目录以及同一提交上切换分支后旧请求失效。 |
| 嵌套 URL 同步 | 通过 Tauri IPC 对根仓库与嵌套仓库的同名子模块执行预览和同步。外部修改嵌套配置后旧预览被拒绝，刷新后仅嵌套配置改变。 |
| 添加和更新到远端 | 在 Linux Xvfb 界面通过本地 HTTP 添加 `libs/验证 repo`，确认暂存区只有 `.gitmodules` 和 gitlink。提交后向临时远端推送新提交，点击 Update to Remote，子模块 HEAD 与远端一致，父仓库仅出现未暂存的指针变更。 |
| 代理挂起与取消 | 通过本地代理接收克隆请求并暂停响应。在桌面点击 Cancel Operation 后，代理端确认连接关闭。界面列出保留的目录和 Git 元数据，父仓库没有新增暂存项。 |
| CI 测试环境 | 只在 Unix 分支创建符号链接测试的临时目录。为两个需提交或合并的克隆单独配置测试身份，并用 `git ls-files -u` 验证冲突。禁用全局身份自动推断（`user.useConfigOnly=true`）后，原先失败的两项测试通过。 |
| Linux 安装包 | `pnpm tauri build --bundles deb` 通过。解包并运行 8.70 MiB 的 deb 中的程序，在 960×640 窗口恢复 10 个仓库标签，侧栏列出 12 个子模块，打开详情核对三个提交指针。 |
| 自动化检查 | Rust 默认配置与 `core.autocrlf=true` 各通过 252 项。隔离系统和全局 Git 配置并设置 `NO_PROXY=*`、`no_proxy=*` 后，代理及子模块相关的 20 项测试通过。前端 21 个测试文件共 137 项通过。格式、Clippy、类型检查、Rust 与前端构建均通过。 |

仍需在 Windows 和 macOS 桌面、Git 2.30、真实 TFS 和企业 NTLM 代理环境中验证。
