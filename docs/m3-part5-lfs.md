# Tine M3 Part 5：Git LFS 大文件管理

> 完成日期：2026-12-23<br>
> 基线：`29565d4`（M3 Part 4 Worktree 路径归一化修复）<br>
> 范围：仅 M3 Part 5。整个 M3 仍未完成；`git lfs migrate`、自动重写历史、服务端文件锁（`lock`/`unlock`/`locks`）、`git lfs prune`、全历史 `fetch --all`、自定义 LFS 协议客户端、主题系统、国际化、全局快捷键体系与自动更新不在本阶段范围内。

## 1. 本阶段范围与非目标

### 已完成范围
- Git LFS 可选外部依赖探测、版本与能力判定、过滤配置作用域（`local` / `worktree` / `global` / `system` / `mixed`）、`pre-push` Hook 状态、自定义 `lfs.storage` 与脱敏 Endpoint 识别（带缓存与手动重新检测）。
- 未安装 Git LFS 时的降级体验：常规 Git 操作、历史 LFS 指针读取与属性规则查看保持可用，明确展示 Windows / macOS / Linux 安装命令、官方页面入口（`https://git-lfs.com`）与重新检测按钮，并对需依赖 `git-lfs` 的操作给出禁用原因。
- 仓库级安全初始化：`git lfs install --local`（必要时 `--skip-repo`），预览影响范围与风险，保护自定义 Hook、外部共享 `core.hooksPath`、符号链接 Hook、bare 仓库与只读配置，并识别退出非零但已写入配置的部分初始化状态。
- 纯 Rust Git LFS v1 指针解析器（统一替换 `history/content.rs` 的分散前缀判断，并用于 Diff 元数据、文件状态与冲突元信息）。
- 追踪规则管理：读取根 `.gitattributes`、子目录 `.gitattributes`、`.git/info/attributes` 与全局 attributes；自动编辑仅作用于根 `.gitattributes`，支持通配符与 `--filename` 字面路径、`lockable`、预览、重复/冲突/路径穿越/符号链接保护、保留注释与无关属性、保护已有暂存与未暂存编辑及哈希过期校验。
- 已跟踪文件独立重规范化预览与执行（`git add --literal-pathspecs --renormalize -- <paths>`），保护部分暂存与冲突并复核 Index 指针结果。
- LFS 文件列表（`@tanstack/react-virtual` 虚拟化支撑 1,000+ 文件）、搜索/筛选与文件详情面板（路径/OID/大小/指针原文/有效属性/HEAD·Index·Worktree 状态/本地缓存/Endpoint/代理来源/可执行与禁用原因）。
- 网络与检出操作：**Fetch**（不修改工作区、无默认 `--all`）、两阶段 **Pull**（下载后复检快照再安全检出，不执行 `git pull` 或移动 HEAD）、指定文件本地缓存检出与下载后检出（逐路径复核、拒绝破坏语义的逗号路径、绝不恢复用户已删除文件或覆盖本地修改），以及 `HistoricalFileViewer` 的只读历史对象缓存下载。
- 每仓库代理隔离与 `git push` / `pre-push` 集成，修复 `cli::network::sync_with_proxy` 使 Git Hook 触发的 `git-lfs` 请求同步接收 LFS Endpoint 代理覆盖。
- 并发控制（`LfsWriteLease`）、任务注册/取消（`LfsTaskGuard`）、进度解析（`GIT_LFS_PROGRESS` + stderr 回退）、空闲超时（60 s）、总超时（30 min）、`process_wrap` 进程树回收、错误分类与凭据/签名 URL 脱敏。
- 与 **Local Changes**、**Diff Viewer**、**Commit History / HistoricalFileViewer**、**ConflictResolutionView**、**Worktree** 与 **Submodule** 的集成。

### 明确非目标与禁用命令
- 不实现 `git lfs migrate import/export`、自动历史重写或全仓库重规范化。
- 不实现服务端文件锁管理（`git lfs lock / unlock / locks`）。
- 不实现 `git lfs prune`、后台自动对象清理或默认 `fetch --all`。
- 不自行实现完整 Git LFS HTTP 协议客户端，不内置/打包 `git-lfs` 二进制，不静默安装系统依赖，不修改全局 Git 配置，不持久化明文凭据。
- 禁止自动执行：`git lfs migrate`、`git lfs prune`、`git lfs uninstall`、`git lfs install --force`、`git add --renormalize .`、`git clean -fdx`、`git reset --hard`。

## 2. Git LFS 外部依赖及兼容策略

Tine 保持混合 Git 引擎设计：
- 只读 Git 对象与历史内容优先复用 `gix`。
- Git LFS 管理与传输通过系统 `git` 调用 `git lfs ...` 子命令执行（遵循 Tine 当前配置的 Git 可执行文件路径；变更 Git 路径时清空 `lfs_version_cache`）。
- `git-lfs` 为可选外部依赖。普通开发与 CI 在未安装 `git-lfs` 时均可正常编译运行；CI（`.github/workflows/ci.yml`）显式安装 `git-lfs` 并设置 `TINE_REQUIRE_GIT_LFS=1`，防止真实 LFS 集成测试被静默跳过。
- 版本能力探测保守推断，运行时仍做兼容回退：
  - `supports_ls_files_json`（`>= 3.0.0`，实测 `3.4.1` 虽未在 `--help` 中列出但支持 `--json`）
  - `supports_status_json`（`>= 2.13.0`）
  - `supports_track_filename` / `supports_track_dry_run`（`>= 2.7.0`）
  - `supports_install_local` / `supports_install_skip_repo` / `supports_fetch_include_exclude`（`>= 2.0.0`）
  - `supports_checkout_conflict_to`（`>= 2.11.0`）

## 3. 安装与环境检测

- **检测入口**：`detect_lfs_version` 执行 `git lfs version`（10 s 超时，无交互环境变量 `LC_ALL=C`、`GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`），结果按 Git 可执行文件路径缓存在 `AppState.lfs_version_cache`，并提供 **Re-detect** 按钮强制刷新。
- **环境探测**：`inspect_lfs_env` 不修改任何文件或配置，也不触发网络传输。结合：
  1. `git lfs env`（解析并脱敏 `Endpoint`、`Endpoint (<remote>)`、`LocalWorkingDir`、`LocalGitDir`、`LocalGitStorageDir`、`LocalMediaDir`、`LfsStorageDir`、`TempDir`、`DownloadTransfers`、`UploadTransfers` 与 filter 配置）。
  2. `git config --show-origin --show-scope --null --get-regexp '^filter\.lfs\.'`（按 Git 原生 `\0` 三元组 `<scope>\0<origin>\0<key>\n<value>\0` 解析；桌面实测发现并修复了此前按 `\t` 分割导致 `Filter scope` 误显 `Not configured` 的缺陷，同时按最终生效键计算 `Local` / `Worktree` / `Global` / `System` / `Mixed`）。
  3. `git rev-parse --git-path hooks/pre-push` 与 `core.hooksPath` 探测（区分 `Missing`、`LfsManaged`、`CustomHook`、`SharedHooksDir`、`Unreadable`、`NotApplicable`）。
  4. `common_dir/config` 可写性检查、`.lfsconfig` 有界读取（64 KiB 上限，拒绝符号链接）、规则存在性与指针存在性探测（`git lfs ls-files --name-only`，离线回退 `gix` Index 指针扫描）。
- **离线降级**：未安装 `git-lfs` 时，通过 `probe_offline_storage` 与 `probe_offline_endpoints` 仍可识别自定义 `lfs.storage`、`.lfsconfig`、`lfs.url`、`remote.<name>.lfsurl` 与过滤配置作用域；UI 显示 Windows（Git for Windows / `winget install GitHub.GitLFS`）、macOS（`brew install git-lfs`）与 Linux（`apt` / `dnf` / `pacman`）安装说明。

## 4. 模块划分与架构

```mermaid
flowchart LR
    UI["Sidebar LfsSection<br/>LfsManagerDialog / LfsDialogs<br/>Changes / Diff / History / Conflict"] -->|"invoke / Channel"| CMD["src-tauri::commands::lfs<br/>+ commands::mod / history"]
    CMD --> STATE["AppState::try_acquire_lfs_write_lease<br/>common_write_locks → lfs_storage_locks → repo write_lock<br/>+ LfsTaskGuard / lfs_version_cache"]
    CMD --> CORE["tine-git::lfs<br/>types / pointer / capability / attributes<br/>discover / network / ops"]
    CORE --> GIX["gix 只读对象/Blob 探测"]
    CORE --> CLI["系统 git / git-lfs CLI<br/>独立 argv / GIT_CONFIG_PARAMETERS / process_wrap"]
```

- **`crates/tine-git/src/lfs/`**（无 Tauri / 前端依赖）：
  - `types.rs`：全部 DTO、枚举与 `format_bytes`。
  - `pointer.rs`：纯 Rust LFS v1 指针解析、有界文件嗅探（4,096 B）与本地对象路径拼接。
  - `capability.rs`：版本/能力解析、`git lfs env` 与 `git config --show-origin --show-scope --null` 解析、`pre-push` Hook 探测、`.lfsconfig` 与 `lfs.storage` 解析。
  - `attributes.rs`：模式校验与转义、多层级 `.gitattributes` 读取、批量 `git check-attr -z --stdin`、根 `.gitattributes` 原子编辑与 `renormalize` 保护。
  - `discover.rs`：文件列表（`ls-files --json` → `--long --size` → 离线 `gix` 索引扫描）、详情深检、Diff 指针元数据提取与冲突各阶段 LFS 元信息。
  - `network.rs`：Endpoint 解析、代理描述与命令构造、进度解析、错误分类、可取消/空闲超时与进程树回收执行器。
  - `ops.rs`：本地初始化预览/执行、Fetch、只读历史对象下载、两阶段 Pull/Checkout 预览与执行、`quick_enrich_status_with_lfs`。
- **`crates/tine-git/src/cli/network.rs`**：扩展 `sync_with_proxy`，使常规 `git push`/`pull`/`fetch` 触发 `git-lfs` Hook 时同步注入 LFS Endpoint 代理覆盖。
- **`src-tauri/src/`**：`state.rs`（`lfs_storage_locks`、`lfs_version_cache`、`LfsWriteLease`）、`commands/lfs.rs`（18 个 IPC 命令）、`commands/mod.rs`（`get_status` / `get_file_diff` 集成）、`commands/history.rs`（`get_historical_file` / `get_historical_file_diff` 集成）。
- **`src/`**：`lib/types.ts`、`lib/ipc.ts`、`lib/lfsModel.ts`、`lib/repoRefresh.ts`、`features/lfs/{LfsSection,LfsManagerDialog,LfsDialogs}.tsx`（`LfsManagerDialog` 按需懒加载）、以及 `Sidebar` / `ChangesPanel` / `DiffViewer` / `HistoricalFileViewer` / `HistoryFilePane` / `ConflictResolutionView` 集成。

## 5. Rust 与 TypeScript 数据模型

所有 DTO 均使用 camelCase serde 与 `src/lib/types.ts` 一一对应：
- 环境与初始化：`LfsCapabilityState`、`LfsConfigScope`、`LfsHookState`、`LfsInstallGuidance`、`LfsEndpointInfo`、`LfsCapabilities`、`LfsEnvironment`、`LfsInitPreview`、`LfsInitResult`。
- 指针：`LfsPointerStatus`（`valid` / `corruptOrNonStandard` / `ordinary` / `tooLargeToConfirm`）、`LfsPointer`、`LfsPointerExtension`、`LfsPointerParseResult`。
- 规则与重规范化：`LfsRuleSource`、`LfsTrackingRule`、`LfsRulesSnapshot`、`LfsRuleAction`、`LfsRulePreview`、`LfsRenormalizePreview`、`LfsRenormalizeResult`。
- 文件与详情：`LfsFileStatus`、`LfsFileEntry`、`LfsFilesSummary`、`LfsLayerState`、`LfsEffectiveAttribute`、`LfsProxyInfo`、`LfsFileDetail`。
- 传输与集成：`LfsTransferStage`、`LfsProgress`、`LfsCheckoutMode`、`LfsPullPreview`、`LfsFileTransferError`、`LfsTransferOutcome`、`LfsErrorKind`、`LfsDiffMetadata`、`LfsConflictStageMeta`、`LfsConflictMeta`。
- 现有类型增量扩展：`ErrorCode`（新增 `gitLfsNotInstalled`、`gitLfsUnsupportedVersion`、`gitLfsNotConfigured`、`objectMissing`）、`StatusEntry`、`FileDiff`、`ConflictFile`、`HistoricalFileContent`。

## 6. Tauri IPC 命令及参数

共注册 18 个 `commands::lfs::*` 命令：

| 命令 | 关键参数 | 返回 |
| --- | --- | --- |
| `detect_lfs_env` | `repoId`, `forceRefresh?` | `LfsEnvironment` |
| `preview_lfs_init` | `repoId`, `skipHooks` | `LfsInitPreview` |
| `init_lfs_local` | `repoId`, `skipHooks`, `expectedHookState` | `LfsInitResult` |
| `list_lfs_rules` | `repoId` | `LfsRulesSnapshot` |
| `preview_lfs_track` | `repoId`, `pattern`, `literal`, `lockable` | `LfsRulePreview` |
| `track_lfs_pattern` | `repoId`, `pattern`, `literal`, `lockable`, `expectedRootAttributesHash?` | `LfsRulesSnapshot` |
| `preview_lfs_untrack` | `repoId`, `pattern` | `LfsRulePreview` |
| `untrack_lfs_pattern` | `repoId`, `pattern`, `expectedRootAttributesHash?` | `LfsRulesSnapshot` |
| `preview_lfs_renormalize` | `repoId`, `paths` | `LfsRenormalizePreview` |
| `renormalize_lfs_files` | `repoId`, `paths`, `expectedSnapshotId` | `LfsRenormalizeResult` |
| `list_lfs_files` | `repoId` | `LfsFilesSummary` |
| `get_lfs_file_detail` | `repoId`, `path`, `remote?` | `LfsFileDetail` |
| `lfs_fetch` | `repoId`, `taskId`, `remote`, `reference?`, `includePaths?`, `progress` | `LfsTransferOutcome` |
| `fetch_historical_lfs_object` | `repoId`, `taskId`, `remote`, `commitOid`, `path`, `expectedOid`, `progress` | `LfsTransferOutcome` |
| `preview_lfs_pull` | `repoId`, `remote`, `reference?`, `paths?`, `mode?` | `LfsPullPreview` |
| `lfs_pull` | `repoId`, `taskId`, `remote`, `reference?`, `paths?`, `expectedSnapshotId`, `progress` | `LfsTransferOutcome` |
| `lfs_checkout` | `repoId`, `taskId`, `paths`, `mode`, `remote?`, `reference?`, `expectedSnapshotId`, `progress` | `LfsTransferOutcome` |
| `cancel_lfs_task` | `repoId`, `taskId` | `bool` |

## 7. Git LFS 命令映射

| 能力 | 实际命令 | 备注 |
| --- | --- | --- |
| 版本检测 | `git lfs version` | 10 s 超时，按可执行路径缓存 |
| 环境信息 | `git lfs env` | 解析后立即脱敏 Endpoint |
| Filter 作用域 | `git config --show-origin --show-scope --null --get-regexp '^filter\.lfs\.'` | 严格按 NUL 三元组解析 |
| 本地初始化 | `git lfs install --local [--skip-repo]` | 禁止 `--force` 与全局修改 |
| 添加/移除规则 | `git lfs track` / 根 `.gitattributes` 原子编辑 | 实测 `git lfs track` 将空格转义为 `[[:space:]]`、方括号为 `\[` `\]`；Tine 精确编辑并保护注释、无关属性及 EOL |
| 属性批量查询 | `git check-attr -z --stdin ...` | 避免逐文件启动子进程 |
| 文件枚举 | `git lfs ls-files --json` → 回退 `--long --size` → 离线 `gix` 扫描 | `3.4.1` 空结果返回 `{"files": null}`，已兼容 |
| 状态补充 | `git status --porcelain=v2 -z` + `git lfs status --json` | 与缓存存在性分离判断 |
| 重规范化 | `git --literal-pathspecs add --renormalize -- <paths>` | 仅处理选中路径并复核 Index 指针 |
| 对象下载 | `git lfs fetch <remote> [ref] [-I <escaped>]` | 默认不含 `--all`；`-I` 按逗号分割，因此拒绝含逗号的选择性路径 |
| 检出 | `git lfs checkout -- <escaped>` | 仅传存在且为合法指针的安全路径，规避 `git lfs checkout` 默认恢复已删除文件的行为 |

## 8. LFS 指针解析

`crates/tine-git/src/lfs/pointer.rs` 实现了不依赖 `git-lfs` 的纯 Rust 规范 v1 解析器：
- 支持 LF、CRLF 与无末尾换行；解析 `version`、算法与 64 位小写十六进制 `sha256` OID、`u64` 字节 `size` 及合规扩展字段（`ext-<n>-<name>`）。
- 严格拒绝仅含版本声明的普通文本、无效十六进制、长度错误、缺 `size`、负数/溢出、重复键、未知算法、裸 CR、二进制内容与超限文本（`MAX_LFS_POINTER_BYTES`）。
- 明确区分 `Valid`、`CorruptOrNonStandard`、`Ordinary` 与 `TooLargeToConfirm`。
- 工作区嗅探函数 `inspect_pointer_file` 限制读取不超过 4,096 B，避免全量读入大文件。
- `history/content.rs` 统一复用该解析器（保持对既有 `history.rs` 缩写 OID 用例的兼容，将合法与损坏/非标准指针标记 `is_lfs_pointer = true`，同时暴露 `lfs_pointer` / `lfs_pointer_error` / `lfs_object_cached`）。

## 9. 追踪规则及 `.gitattributes` 安全保护

- 枚举根 `.gitattributes`、各子目录 `.gitattributes`、`.git/info/attributes` 与 `core.attributesFile`（全局只读展示，注明来源和只读原因）。
- 自动编辑范围严格限制在根目录 `.gitattributes`，支持保留注释、无关属性（如 `eol=` / `diff=` / `merge=`）与原始 CRLF/LF 行尾，采用原子替换写入。
- 校验规则模式与路径：保护中文/空格/方括号/星号/前导 `-`/反斜杠/路径穿越/`.git` 目录/符号链接逃逸，并拒绝损坏、冲突或已存在冲突标记的 `.gitattributes`。
- 若根 `.gitattributes` 已存在用户暂存或未暂存改动，或在预览与执行之间内容摘要（SHA-256）变化，拒绝自动覆盖。
- `Renormalize` 作为独立确认步骤：预览影响路径、拒绝冲突与同一文件同时存在暂存/未暂存修改（保护部分暂存），执行后逐文件验证 Index blob 已是合法 LFS 指针。

## 10. 文件状态及本地对象缓存判断

列表与详情将以下维度独立判断，不将 `git lfs ls-files` 状态标志直接等同于工作区或缓存状态：
- **HEAD / Index / Worktree**：分别探测 `git` 树与索引中的 blob 是否为合法指针，工作区文件使用有界 4 KiB 嗅探（不读取完整二进制文件）。
- **本地缓存状态**：直接按 `resolve_lfs_media_dir`（优先 `lfs.storage`，否则 `common_dir/lfs/objects`）检查 `<media>/<oid[0..2]>/<oid[2..4]>/<oid>` 的 `fs::metadata`（不做后台全量哈希扫描）。
- **状态分类**：`checkedOut`、`pointerOnly`、`missingObject`、`modified`、`deleted`、`stagedNew`、`untrackedNew`、`conflicted`、`invalidPointer`、`unknown`。

## 11. Fetch / Pull / Checkout 工作流

- **Fetch**：用户显式选择 remote 与可选 ref/path，默认仅下载对象，不修改工作区，不提供默认 `--all`。
- **Pull**：拆分为两阶段：先预览并获取快照 `snapshotId`（含 `head_oid`、`head_branch`、`root_attrs_hash`、允许检出集合与受保护集合），执行 Fetch 后**再次校验快照与工作区安全条件**；若下载期间用户或外部 Git 改动了目标文件、切换了分支或变更了 `.gitattributes`，安全拒绝检出并保留已下载缓存对象。绝不隐式执行 `git pull` 或移动 HEAD。
- **Checkout**：区分“仅检出本地已缓存对象（`localOnly`）”与“下载并检出选中文件（`fetchAndCheckout`）”；缓存缺失时明确提示；对通配符/方括号/空格/前导 `-` 路径按 gitignore(5) 规则转义并逐一复核；检出后再次嗅探磁盘文件确认已不再是指针。绝不恢复已删除文件、绝不覆盖已修改真实文件或损坏指针、绝不绕过符号链接逃逸。
- **历史只读下载**：`HistoricalFileViewer` 仅允许将选中历史提交对应的 LFS 对象下载到本地缓存（`fetch_historical_lfs_object`），核验目标 OID 已缓存，不会覆盖当前工作区。

## 12. Git Push 与 Hook 集成

- 保持现有 `git push` 与 Git LFS `pre-push` Hook 流程，绝不使用 `--no-verify` 绕过。
- `cli::network::sync_with_proxy` 已修复：当操作涉及 HTTP(S) 或解析出的 LFS Endpoint 为 HTTP(S) 时，同步注入 `-c http.<lfs_url>.proxy=...` 与 `-c http.<origin>.proxy=...`（覆盖被污染的仓库级 `http.<url>.proxy`），并移除子进程代理环境变量以避免 `NO_PROXY` 绕过。
- 初始化保护实测发现：`git lfs install --local` 在遇到自定义 `pre-push` Hook 时即使退出码为 2，仍会先向 `.git/config` 写入 `[lfs]` 与 `[filter "lfs"]`。Tine 通过预检 Hook 状态阻止自动覆写，提供显式 `--skip-repo` 选项，并在检测到部分写入时如实报告 `partial_config_written`。

## 13. 代理继承及网络隔离

复用 M3 Part 2 `ProxyConfigResolution`（`followSystem` / `disabled` / `custom`）：
- 按 `remote.<name>.lfsurl` → `lfs.url` → `git lfs env` → `.lfsconfig` → remote URL 解析实际 LFS Endpoint。
- 构造 `GIT_CONFIG_PARAMETERS` 注入 `http.proxy`、`remote.<name>.proxy` 与 `http.<endpoint/origin/remote>.proxy`，并移除 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` 及其小写变体；无效代理配置直接阻止传输（fail closed），不修改 `.git/config` 或全局配置。
- 非 HTTP(S) 传输（如 SSH、`file://`）在 `LfsEndpointInfo.limitation` 中明确标注 HTTP 代理不适用。
- **真实网络测试关键发现**：Go `httpproxy` 在 `git-lfs` 中会对 `127.0.0.1`、`localhost` 与 `::1` 强制旁路代理。因此在 `crates/tine-git/tests/lfs_proxy.rs` 中构建了 `AliasForwardProxy`，将非 loopback 测试域名 `lfs.internal.test` / `git.internal.test` 转发至本地服务，真实验证了：
  - `custom` 模式下 `git-lfs pre-push` Hook 与 `lfs_fetch` 的 Batch API 请求均命中 `proxy_a`（覆盖仓库级被污染的 `http.<lfs_url>.proxy=proxy_b`，且在 `NO_PROXY='*'` 下仍生效）。
  - `disabled` 模式在 loopback 直连成功，在非 loopback 下对被污染 `proxy_b` 命中为 0。
  - `followSystem` 在 `NO_PROXY='*'` 下遵守环境旁路，在取消 `NO_PROXY` 时命中 `proxy_b`。
  - `ProxyConfigResolution::Invalid` 直接拦截。
  - HTTP `407` 分类为 `ProxyAuthFailed`。
  - 注意：测试中 `MockLfsServer` 返回的对象下载 URL 仍为 `http://127.0.0.1:<storage_port>/objects/<oid>?X-Amz-Signature=mocksecret123`，因此对象 GET 走 loopback 直连，Batch API 经过转发代理；该 URL 仅用于离线测试并验证签名查询参数脱敏。

## 14. Endpoint 与凭据脱敏

复用并扩展 `redact_text` 与前端 `redactLfsDiagnostic`：覆盖 HTTP Basic userinfo、Bearer Token、`Authorization`、`Proxy-Authorization`、签名查询参数（如 `X-Amz-Signature=mocksecret123`）、`git lfs env` Endpoint、进度消息、错误详情与 Command Log。所有子进程均禁用交互式终端认证（`GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`），不持久化任何凭据。

## 15. 并发控制与数据安全

- `AppState` 新增 `lfs_storage_locks` 与 `lfs_version_cache`，以及 `LfsWriteLease`，统一按固定全局顺序加锁以避免死锁：
  `common_write_locks`（共享配置/Hook/引用） → `lfs_storage_locks`（共享对象存储） → `repo write_lock`（当前工作树）。
- `init_lfs_local` 持有共享配置/Hook 锁与工作树锁；`lfs_fetch` / `fetch_historical_lfs_object` / `lfs_pull` / `lfs_checkout`（下载模式） / `renormalize` 按需锁定解析后的 LFS 对象存储路径，因此与 linked worktree 共享存储、Worktree Move/Remove 及 Submodule 操作安全互斥，同时允许无关仓库并行。
- `LfsTaskGuard` 在创建时绑定 `repo_id`，在 drop 时统一清理任务注册；任务执行使用 `process_wrap`（Unix `ProcessGroup` / Windows `CreationFlags(0x0800_0000)` + `JobObject` + `KillOnDrop`），支持主动取消、60 s 空闲超时与 30 min 总超时，失败后不删除既有缓存对象或用户文件。

## 16. Worktree 与 Submodule 集成

- 对象存储路径始终通过 `resolve_lfs_media_dir` 动态解析（支持 `lfs.storage` 与 linked worktree 共享 `common_dir`），禁止硬编码 `<worktree>/.git/lfs/objects`。
- 每个 linked worktree 保留独立 `HEAD`、Index、工作区状态与 Tine 代理配置；子模块按其独立仓库上下文解析 LFS 环境与代理。
- 前端 LFS 操作完成后通过 `refreshRelatedWorktrees` 仅刷新同 `commonDir` 的活跃兄弟标签，不唤醒挂起标签的重查询；`lfsFiles` 与 `lfsDetail` 已加入 `HEAVY_REPO_QUERY_SCOPES` 以支持后台挂起清理。

## 17. 大文件性能与资源控制

- 打开仓库、普通刷新与历史文件查看均不自动下载 LFS 对象；非 LFS 仓库在 Sidebar 中不预拉取完整文件列表。
- 列表使用 `@tanstack/react-virtual` 虚拟滚动与路径/OID 搜索筛选；`LfsManagerDialog`、`LfsDialogs` 均按需 `React.lazy` 分包（`LfsSection` 4.99 kB、`lfsModel` 5.32 kB、`LfsDialogs` 20.15 kB、`LfsManagerDialog` 28.89 kB）。
- 避免逐文件启动 Git 子进程（使用批量 `git check-attr -z --stdin` 与 `git lfs ls-files --json`）。
- 临时压测与观察（Linux x86_64，debug 构建，单次运行）：
  - `lfs_worktree_custom_storage_and_1000_files_plus_100mib_bounded_read`：1,001 个 LFS 文件（1,000 个已提交指针 + 1 个 100 MiB 未跟踪二进制文件）全量列表读取耗时约 91–100 ms（`ls-files --json`），100 MiB 文件仅按 4 KiB 有界嗅探识别，未全量读入内存。
  - 解包 release DEB 桌面端（3 个打开标签 + `LfsManagerDialog` `Files (1000)` + 详情面板，不含 WebKit 子进程 RSS）：主进程 `VmRSS = 194,480 kB`（189.9 MiB），`45` 线程，`0` 个常驻 `git` 子进程；通过 `Ctrl+W` 关闭全部 3 个标签后回落至 `190,332 kB`（185.9 MiB），`41` 线程，`0` 个常驻 `git` 子进程。

## 18. 自动化测试结果

测试环境：Linux x86_64、Git `2.43.0`、隔离解压的 `git-lfs/3.4.1 (GitHub; linux amd64; go 1.22.2)`（从 Ubuntu `git-lfs_3.4.1-1ubuntu0.5_amd64.deb` 解包至临时目录，未全局安装、未修改用户 Git 配置）、Rust stable、Node.js + pnpm + Vitest。

| 检查项 | 结果 |
| --- | --- |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | 通过（零警告） |
| `PATH="$LFS_BIN:$PATH" TINE_REQUIRE_GIT_LFS=1 NO_PROXY='*' no_proxy='*' cargo test --workspace --locked` | **300 项通过**（`tine_lib` 32、`tine_git` lib 112、`commit_operation` 28、`conflict` 32、`history` 16、`integration` 25、`lfs` 5、`lfs_proxy` 1、`proxy_network` 6、`rebase` 17、`submodule` 12、`submodule_proxy` 2、`worktree` 12） |
| `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=true ... cargo test --workspace --locked` | **300 项通过** |
| 未安装 `git-lfs` 的默认 `PATH` 下 `cargo test --workspace --locked` | 通过（`lfs` / `lfs_proxy` 按离线降级与环境检查逻辑通过） |
| 隔离 `GIT_CONFIG_NOSYSTEM=1` + `user.useConfigOnly=true` + `NO_PROXY='*'`（`lfs` / `lfs_proxy` / `proxy_network` / `submodule_proxy` / `worktree`） | **26 项通过**（5 + 1 + 6 + 2 + 12） |
| 取消 `NO_PROXY` / `no_proxy` 下 `lfs_proxy` | **1 项通过**（`followSystem` 实测命中 `proxy_b`） |
| `cargo build --workspace --locked` | 通过 |
| `pnpm typecheck` | 通过 |
| `pnpm test` | **23 个测试文件，148 项通过**（新增 `src/lib/lfsModel.test.ts` 5 项；扩展 `src/lib/repoRefresh.test.ts`） |
| `pnpm build` | 通过 |
| `pnpm tauri build --bundles deb` | 通过（`Tine_0.1.0_amd64.deb`，**9.64 MiB**） |

> 基线对比：M3 Part 4 结束时 Linux Rust 274 项 / 前端 143 项（22 文件）；M3 Part 5 后 Linux Rust **300 项**（+26）/ 前端 **148 项**（23 文件，+5）。

新增真实 `git-lfs` 集成测试覆盖：未安装降级、本地初始化与自定义/共享 Hook 及 bare 保护、Track/Untrack/Renormalize 与部分暂存/Patch 阻止、真实离线 HTTP LFS Batch + 独立端口对象存储下的 Push/Fetch/Pull/Checkout/历史下载/401·403·404·507 错误/取消/挂起超时、自定义 `lfs.storage` + linked worktree + 1,001 文件与 100 MiB 有界读取、以及多代理模式与 `pre-push` Hook 代理穿透（`crates/tine-git/tests/lfs.rs` 与 `lfs_proxy.rs`）。

## 19. 真实桌面验证结果（Linux Xvfb + 解包 DEB）

将 `target/release/bundle/deb/Tine_0.1.0_amd64.deb` 解包至临时目录，在 `xvfb-run` + `dbus-run-session` + 隔离 XDG 目录与临时仓库下运行 `usr/bin/tine` 并通过 XTest 点击截图验证：

| 场景 | 验证方式 | 结果 |
| --- | --- | --- |
| 未安装 Git LFS 的 Sidebar 降级状态 | Xvfb 截图（`no git-lfs` `PATH`） | 通过：显示红点、`Missing LFS`、`1 rule`、`1 object missing locally`、`Install Git LFS for full support`，`+` 禁用 |
| 未安装 Git LFS 的 Overview 安装指引 | Xvfb 点击 + 截图（修复后 DEB） | 通过：显示 `Git LFS is not installed`、Windows/macOS/Linux 安装命令、`Official page (https://git-lfs.com)`、`Copy URL`、`Re-detect` 与 `Filter scope: Repository local` |
| 已安装 Git LFS 的 Sidebar 就绪状态 | Xvfb 截图（隔离 `git-lfs 3.4.1`） | 通过：绿点、`Ready`、`1 rule`、`1 object missing locally`、`Local Changes 1` |
| Local Changes 与 Diff Viewer 指针差异 | Xvfb 点击 + 截图 | 通过：`sample.bin LFS` 徽章、`Git LFS Pointer Diff` 卡片（`Delta: -4 B`、`Current object cached`、前/后 OID 与大小、`Show Raw Pointer Diff`），行/块 patch 工具栏已隐藏 |
| Overview 过滤作用域与已配置按钮 | Xvfb 点击 + 截图（修复后 DEB） | 通过：首轮截图发现 `Filter scope: Not configured` bug；修复 NUL 解析后实测显示 **`Filter scope: Repository local`**、`git-lfs/3.4.1` 与次级按钮 **`Re-run Local Setup…`** |
| `Files (2)` 列表与 `Tracking Rules (1)` | Xvfb 点击 + 截图 | 通过：`MISS missing.bin`（`not cached`）与 `MOD sample.bin`（`cached`）；规则页在 `1360×860` 与 `960×640` 下均无溢出 |
| `repo-lfs-1000` 虚拟化 `Files (1000)` + 文件详情 | Xvfb 点击 + 截图（修复后 DEB） | 通过：快速渲染 1,000 行虚拟列表，选中 `assets/item_0000.bin` 后详情面板完整显示 Copy Path/OID、状态、64 位 OID、大小、缓存状态、HEAD/Index/Worktree、有效属性、指针原文及动作禁用态；`960×640` 下双栏滚动正常 |
| 关闭全部标签后资源释放与持久化 | `Ctrl+W` ×3 + `/proc` 采样 + 重启核对 | 通过：释放 4 线程与约 4 MiB RSS，无残留 `git` 子进程，`repos.json` 保存空 `openTabs` 并在下次启动回到欢迎页 |

**未在桌面 UI 中单独逐按钮点击、而由 Rust 集成测试 / Vitest 覆盖的场景**：
- 实际在弹窗内完成 `Init`、`Track`、`Untrack`、`Renormalize`、`Fetch`、`Pull`、`Checkout`、进度取消、本地修改保护、工作树/子模块切换与历史文件只读下载按钮（已由 `tests/lfs.rs`、`tests/lfs_proxy.rs`、`src-tauri/src/state.rs` 及前端 Vitest 覆盖）。
- Windows / macOS 桌面真机、Git 2.30 实机、`git-lfs` 2.x 实机、真实 GitHub/GitLab/TFS/NTLM 代理以及推送后的 GitHub Actions（Ubuntu/Windows）CI 运行结果。

## 20. 跨平台兼容性

- 全部 Git 与 Git LFS 调用均使用结构化 argv，无 shell 字符串拼接，兼容空格与中文路径，并通过 `GIT_CONFIG_COUNT=1 core.autocrlf=true` 全量测试。
- `process_wrap` 在 Unix 使用 `ProcessGroup`、在 Windows 使用 `CREATE_NO_WINDOW`（`0x0800_0000`）与 `JobObject` + `KillOnDrop` 回收子进程树。
- `.gitattributes` 编辑保留原始 CRLF/LF 行尾；指针解析兼容 CRLF/LF 与无末尾换行。
- `.github/workflows/ci.yml` 已添加 Ubuntu（`apt-get`）与 Windows（`choco` 按需）安装 `git-lfs` 并显式启用 `TINE_REQUIRE_GIT_LFS=1`。

## 21. 已知限制及未验证事项

- **未在 Windows / macOS 真机与 Git 2.30 / `git-lfs` 2.x 实机验证**：本次仅在 Linux x86_64、Git `2.43.0`、`git-lfs` `3.4.1` 下完成测试与桌面验证。
- **无远端仓库时的详情页 Endpoint 文案**：桌面验证 `repo-lfs-1000`（无任何 remote）时，文件详情面板的 `Endpoint` 字段显示了默认回退名 `origin`（不影响任何功能，后续可改为 `None configured`）。
- **测试对象传输 loopback 旁路**：`tests/lfs_proxy.rs` 已验证 `lfs.internal.test` 的 Batch API 经由转发代理且覆盖污染配置，但对象下载 URL 在离线夹具中仍指向 `127.0.0.1`，因 Go `httpproxy` 对 loopback 强制直连而未经过转发代理；真实内网/公网非 loopback 对象存储将在后续真机或扩展别名代理中进一步复验。
- **特殊字符与路径限制**：由于 `git lfs fetch -I` 按逗号分割 pattern，包含逗号的文件路径会被安全拒绝用于选择性 `-I` 下载。
- **推送后 CI 待复验**：本次仅完成本地提交，未执行 `git push`，远端 Ubuntu / Windows GitHub Actions 需在推送后确认。
- **后续版本规划**：服务端文件锁（`lock`/`unlock`/`locks`）、`git lfs prune`、`git lfs migrate`、历史重写及大型媒体预览均未纳入本阶段。
