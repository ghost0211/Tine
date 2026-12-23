# Tine M3 Part 4：Git Worktree 工作树管理

> 完成日期：2026-12-23<br>
> 基线：`b06c717`（M3 Part 3 Submodule 子模块管理验收完成）<br>
> 范围：仅 M3 Part 4。整个 M3 仍未完成；Git LFS、完整主题系统、国际化、全局快捷键配置中心、自动更新、正式发布流程、强制删除工作树、自动删除关联分支、后台自动 prune 与完整 `git worktree repair` 高级修复工具不在本阶段范围内。

## 1. 本阶段范围与非目标

### 已完成范围
- Sidebar **Worktrees** 分区：列出当前仓库及其全部 linked worktree（含 bare 主仓库与从任意 linked worktree 反查整个集合），支持折叠/展开、数量统计、刷新、新建入口与失效记录提示点。
- **WorktreeDetailDialog**：展示完整工作树路径、独立 Git 目录、共享 Git common 目录、主/linked/当前/已打开状态、分支或 Detached/Unborn HEAD、完整与短 SHA、提交摘要、锁定与失效原因、暂存/未暂存/未跟踪/ignored/冲突计数、进行中操作、已初始化子模块及动作禁用原因，支持复制路径与 SHA。
- **CreateWorktreeDialog**：支持四种模式（已有本地分支、从起点创建新分支、从远程跟踪分支创建本地跟踪分支、Detached HEAD），支持路径建议、目录选择、手动输入、后端实时预览/校验、创建后自动在新标签打开、取消与错误恢复提示。
- 独立标签打开与切换：复用 M3 Part 1 `openRepo` 去重、激活与挂起恢复流程；禁止为同一工作树重复创建标签或重复启动 watcher。
- **Lock / Unlock**（含可选原因与确认）、**Move**（官方 `git worktree move` 与 `repos.json` 路径迁移）、**Safe Remove**（无 `--force`，全面保护脏文件、未跟踪、ignored 文件、冲突、进行中操作、孤立分离提交与子模块，不删除分支）、**Prune**（`--dry-run --verbose` 预览、默认过期策略与可选 `--expire now`、锁定保护与过期快照拒绝）。
- 与 **Branches** / **Remote branches** / **Commit Graph** 集成：标记被其他工作树占用的本地分支（`WT` 徽章 + Tooltip + 跳转按钮）、禁用不安全的 Switch/Delete（后端独立校验）、从分支/远程分支/提交右键及详情页创建工作树。
- 共享仓库写锁（`WorktreeWriteLease`）、路径预订、操作快照过期校验与跨工作树协同刷新。

### 明确非目标
- 不提供 `git worktree remove --force`、`git clean -fdx`、`git reset --hard`、`rm -rf` 或 `remove_dir_all` 兜底删除。
- 移除工作树不自动删除对应本地分支。
- 不在后台自动执行 `prune`，也不自动解锁后清理。
- 不直接编辑或删除 `.git/worktrees` 下的 Git 管理文件。
- 不包含 Git LFS、主题系统、i18n、全局快捷键配置中心、自动更新与完整 `worktree repair` 修复工具。

## 2. 架构与模块划分

```mermaid
flowchart LR
    UI["Sidebar / WorktreesSection<br/>WorktreeDetailDialog / WorktreeDialogs<br/>CommitContextMenu / CommitDetailPane"] -->|"invoke"| CMD["src-tauri::commands::worktree<br/>+ commands::mod::apply_ref_action"]
    CMD --> LEASE["AppState::try_acquire_worktree_lease<br/>try_acquire_common_ref_write_lease<br/>统一 busy_paths 与 common_write_locks"]
    CMD --> CFG["ConfigStore::migrate_repo_path<br/>remove_stale_repo_path (repos.json)"]
    CMD --> CORE["tine-git::worktree<br/>types / parse / path / discover / ops"]
    CORE --> CLI["系统 Git CLI<br/>独立 argv / -z / -- / --end-of-options"]
    CORE --> REUSE["复用 tine-git::submodule<br/>canonical_common_dir / detect_operation_in_git_dir<br/>check_detached_unique_commit / simplify_path_key"]
```

- **`crates/tine-git/src/worktree/`**（不依赖 Tauri 或前端）：
  - `types.rs`：`WorktreeIdentityInfo`、`WorktreeStateFlags`、`WorktreeActionCapabilities`、`WorktreeEntry`、`WorktreeSnapshot`、`WorktreeDetail`、`WorktreeCreateMode`/`Request`/`Preview`、`WorktreeActionResult`、`WorktreePruneCandidate`/`Preview`/`Result`。
  - `parse.rs`：`-z` NUL 分隔与 legacy `--porcelain` 双解析器（含 C 转义路径还原与 CRLF 处理）、含 ignored 记录的 porcelain v2 计数解析、`git worktree prune --verbose` 行解析与 `-z` 不支持错误探测。
  - `path.rs`：基于最深已存在祖先规范化的 `normalize_existing_or_parent`、平台相关路径比较/重叠判断、`.git` 段落（含大小写/尾部点空格/`GIT~1`）防护、目标路径安全校验、锁原因校验与默认兄弟目录建议。
  - `discover.rs`：`detect_worktree_identity`、受控并发（`buffered(4)`）列表探测、快速分支占用查询、详情深检（ignored、已初始化子模块、分离 HEAD 独有提交与 SHA-256 快照）、Prune 预览与候选集合快照。
  - `ops.rs`：创建预览与可取消/超时的 `create_worktree`（`ProcessGroup` / `JobObject` + `KillOnDrop`）、`lock`/`unlock`/`move`/`remove`/`prune` 与轻量 `verify_worktree_open_path`。
- **`crates/tine-git/src/types.rs` & `read/mod.rs`**：`RepoInfo` 增加 `common_dir: Option<String>`（`#[serde(default)]`），由 `canonical_common_dir` 计算。
- **`src-tauri/src/`**：
  - `state.rs`：`RepoContext.common_git_dir`、统一 `busy_paths`（同时协调 submodule 与 worktree）、`common_write_locks`、`WorktreeWriteLease`、`try_acquire_worktree_lease`、`try_acquire_common_ref_write_lease` 与开放标签查询辅助方法。
  - `config.rs`：`migrate_repo_path` 与 `remove_stale_repo_path`（不覆盖目标已有设置、保留未知字段）。
  - `watcher.rs`：非递归监听 `<common_dir>/worktrees` 并在 `metadata_scope` 中识别 `"worktrees"`，支持新建 `worktrees/` 后动态挂接。
  - `commands/worktree.rs`：13 个薄 IPC 命令；`commands/config.rs` 新增只读 `get_repo_config`；`commands/mod.rs` 中 `apply_ref_action` 改用共享引用写锁并增加后端分支占用校验。
- **前端**：
  - `src/lib/worktreeModel.ts`：状态徽章组合、标签/Tooltip、分支占用映射、标签匹配、创建表单校验与跨标签异步有效性判断。
  - `src/lib/repoRefresh.ts`：新增 `refreshRelatedWorktrees`，并把 `worktreeDetail` 加入 `HEAVY_REPO_QUERY_SCOPES`。
  - `src/features/worktrees/`：`WorktreesSection.tsx`、`WorktreeDetailDialog.tsx`、`WorktreeDialogs.tsx` 均按需 `React.lazy` 分块。
  - 集成于 `Sidebar.tsx`、`RefDialog.tsx`、`CommitContextMenu.tsx`、`CommitDetailPane.tsx`、`CommitGraphView.tsx`、`ChangesPanel.tsx`、`StashGroup.tsx`、`SyncControls.tsx` 与 `App.tsx`。

## 3. 工作树身份模型

严格通过 Git 本身获取路径，禁止通过目录名拼接 `.git/worktrees/...`：
- `git rev-parse --git-dir`
- `git rev-parse --git-common-dir`
- `git rev-parse --is-bare-repository`
- 非 bare 时调用 `git rev-parse --show-toplevel`

相对输出基于 `repo_path` 解析并 canonicalize。以 `canonical_git_dir == canonical_common_dir` 判断 `is_main`，否则为 `is_linked`。

每个 linked worktree 在 Tine 中仍拥有独立的：
- 运行时 `repo_id`（按 `canonical_git_dir` 去重，不因 `common_dir` 相同合并标签）
- `HEAD`、Index、Local Changes 与提交草稿
- 历史面板与选择状态
- 文件监听与标签生命周期（Active / Suspended / Closed）
- `repos.json` 中独立路径键的 `workspaces` 与 `repoSettings.proxy`

同时正确识别共享的 Git 对象库、分支引用、远程引用、标签、Stash 与 Worktree 管理记录。

## 4. Git directory 与 common directory 的区别

| 维度 | Per-Worktree Git Directory (`git_dir`) | Shared Git Common Directory (`common_dir`) |
| --- | --- | --- |
| 主工作树 | `<repo>/.git`（或 separate-git-dir） | 与 `git_dir` 相同 |
| linked worktree | `<common_dir>/worktrees/<id>` | 指向主仓库 `.git` |
| bare 仓库 | `<hub>.git` | 与 `git_dir` 相同 |
| 归属内容 | `HEAD`、`index`、`MERGE_HEAD`、`rebase-merge/`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`config.worktree` | `objects/`、`refs/`、`packed-refs`、`config`、`logs/`、`worktrees/` |
| Tine 用途 | `repo_id` 去重、运行态与操作横幅检测 | 共享写锁、分支占用集合、跨工作树刷新协调 |

## 5. 工作树数据模型

- **`WorktreeEntry`（轻量列表项）**：`path`、`rawPath`、`canonicalPath`、`gitDir`、`commonDir`、`isMain`/`isCurrent`/`isBare`/`isLinked`/`isOpenInTine`、`headOid`/`shortOid`/`headBranch`/`branchRef`、`isDetached`/`isUnborn`、`isLocked`/`lockReason`、`isPrunable`/`pruneReason`、`isMissing`/`isInaccessible`/`isCorrupt`、暂存/未暂存/未跟踪/冲突计数、`operationInProgress`、`unavailableReason`、`hasInvalidUtf8`、`unknownFields`、`flags`、`actions`。
- **`WorktreeDetail`（按需深检）**：在 `entry` 基础上增加 `headSubject`、`ignoredCount`、`hasIgnoredFiles`、`hasDetachedUniqueCommit`、`hasInitializedSubmodules`、`initializedSubmodulePaths`、`removalBlockers`、`moveBlockers`、`safetyWarnings`、`snapshot` 与 `commonDirMatchesRepo`。
- **`WorktreeSnapshot`**：包含 `commonDir`、`worktreePath`、`canonicalPath`、`gitDir`、`isMain`/`isBare`、`headOid`/`headBranch`、`isDetached`/`isUnborn`、`isLocked`/`lockReason`、`isPrunable`/`pruneReason`、`isMissing`/`isInaccessible`/`isCorrupt`、5 类文件计数（含 `ignoredCount`）、`operationKind`、`hasDetachedUniqueCommit`、`initializedSubmodules` 及其 SHA-256 `snapshotId`。

## 6. Tauri IPC 命令及参数

| 命令 | 参数 | 返回 |
| --- | --- | --- |
| `list_worktrees` | `repoId` | `WorktreeEntry[]`（Tauri 层补充 `isOpenInTine` 与打开态禁用原因） |
| `get_worktree_detail` | `repoId`, `path` | `WorktreeDetail` |
| `suggest_worktree_path` | `repoId`, `branchOrRef` | `string` |
| `preview_create_worktree` | `repoId`, `request` | `WorktreeCreatePreview` |
| `create_worktree` | `repoId`, `request`, `expectedPreview`, `taskId` | `WorktreeActionResult` |
| `lock_worktree` | `repoId`, `path`, `reason?`, `expectedSnapshot` | `WorktreeActionResult` |
| `unlock_worktree` | `repoId`, `path`, `expectedSnapshot` | `WorktreeActionResult` |
| `move_worktree` | `repoId`, `path`, `targetPath`, `expectedSnapshot` | `WorktreeActionResult` |
| `remove_worktree` | `repoId`, `path`, `expectedSnapshot` | `WorktreeActionResult` |
| `preview_prune_worktrees` | `repoId`, `expire?` | `WorktreePrunePreview` |
| `prune_worktrees` | `repoId`, `expire?`, `expectedSnapshotId` | `WorktreePruneResult` |
| `verify_worktree_open_path` | `repoId`, `path` | `string` |
| `cancel_worktree_task` | `repoId`, `taskId` | `boolean` |
| `get_repo_config` | 无 | `RepoConfig`（只读同步后端迁移后的最新配置） |

## 7. Git 命令映射

| 功能 | Git 命令（结构化 argv，无 shell 拼接） |
| --- | --- |
| 身份发现 | `rev-parse --git-dir --git-common-dir --is-bare-repository` 与 `--show-toplevel` |
| 列表枚举 | `worktree list --porcelain -z`（不支持 `-z` 时回退 `--porcelain`） |
| 轻量状态 | `status --porcelain=v2 -z -uall --branch` |
| 深度状态（详情/移除前） | `status --porcelain=v2 -z -uall --ignored=matching --ignore-submodules=none --branch` |
| 起点解析 | `rev-parse --verify --end-of-options <start>^{commit}` |
| 分支名校验 | `check-ref-format refs/heads/<branch>`（远程分支检查 `refs/remotes/<upstream>`） |
| 创建（已有分支） | `worktree add -- <target> <branch>` |
| 创建（新分支） | `worktree add --no-track -b <branch> -- <target> <resolved_oid>` |
| 创建（跟踪远程） | `worktree add --track -b <local> -- <target> refs/remotes/<upstream>` |
| 创建（Detached） | `worktree add --detach -- <target> <resolved_oid>` |
| 锁定 / 解锁 | `worktree lock [--reason=<reason>] -- <path>` / `worktree unlock -- <path>` |
| 移动 | `worktree move -- <source> <target>`（无 `--force`，无复制删除兜底） |
| 安全移除 | `worktree remove -- <path>`（无 `--force`，不删分支） |
| Prune 预览 / 执行 | `worktree prune --dry-run --verbose --expire=<policy>` / `worktree prune --verbose --expire=<policy>` |

注意：锁定使用 `--reason=<value>` 防止以 `-` 开头的理由被误解析为参数；新分支创建显式传入 `--no-track` 和已解析 OID，避免隐式错误跟踪或覆盖已有分支。

## 8. 同仓库多工作树并发写锁设计

- `AppState` 维护：
  - `common_write_locks: Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>`（按 canonical `common_dir` 索引，闲置时 `strong_count == 1` 自动清理）；
  - `busy_paths: Mutex<HashMap<PathBuf, PathReservation>>`（同时服务 `submodule` 与 `worktree` 操作，阻止并发 `open_repo` 和路径重叠写入）。
- **`try_acquire_worktree_lease`**：在短暂持有 `open_lock` 期间：
  1. 校验预订路径与 `busy_paths` 是否重叠（命中返回 `lockBusy`）；
  2. 收集全部共享 `common_git_dir` 或工作区路径与 `reserved_paths` 重叠的未关闭 `RepoContext`；
  3. 对 `reject_open_paths`（Move 的源/目标、Remove 的目标、Prune 可识别的候选路径）只要匹配到任意已打开或挂起标签即拒绝；
  4. 按 `common_write_lock` → `repo_id` 排序后的全部 `ctx.write_lock` 执行非阻塞 `try_lock_owned()`（无死锁、任一失败立即全部释放并返回 `lockBusy`）；
  5. 将预订路径写入 `busy_paths`；租约 `Drop`（含取消或 panic unwind）自动释放所有锁、路径预订与闲置 `common_write_locks`。
- **`try_acquire_common_ref_write_lease`**（供 `apply_ref_action` 使用）：仅获取 `common_write_lock` 与调用方自身 `write_lock`，既与 worktree 管理操作和兄弟分支操作互斥，又不阻塞其他工作树的独立 `create_commit`。
- 与 `SubmoduleWriteLease` 完全兼容且共用 `busy_paths`，无关仓库始终完全并行。

## 9. 路径安全、用户数据保护和过期快照

- **路径安全**：拒绝相对路径、控制字符/NUL、文件系统根、目标为符号链接、父路径穿越进 `.git` / `common_dir`（含大小写及 `.git.` / `GIT~1`）、非空目录（创建）、任意已存在目录（移动）、与现有工作树冲突路径。允许包含中文、空格、方括号与前导 `-` 的目标目录名。
- **创建失败不盲删**：取消、超时（120s）或 Git 失败时通过 `ProcessGroup` / `JobObject` + `KillOnDrop` 回收子进程，绝不删除目录、分支或 Git 元数据，并给出检查提示。
- **移除保护**：阻止主工作树、当前工作树、已打开/挂起标签及重叠嵌套标签、锁定、缺失、不可访问、损坏/身份不匹配、暂存、未暂存、未跟踪、**独立检测的 Git ignored 文件**、未解决冲突、Merge/Rebase/Cherry-pick/Revert/sequencer 进行中操作、Detached HEAD 独有不可达提交以及包含已初始化子模块的工作树。
- **移动保护**：阻止主工作树、当前/已打开/重叠标签、锁定、缺失/不可访问/损坏、冲突、进行中操作与已初始化子模块（Git 官方限制）；脏文件允许移动但给出警告。
- **过期快照**：Lock、Unlock、Move、Remove 与 Prune 均在取得写锁后重读实际状态并比对 `snapshotId`（包含在同一提交 OID 上切换分支的场景）；不匹配立即返回 `staleSnapshot`。

## 10. 独立标签与生命周期

- 双击工作树、点击 **Open in Tab** 或从分支行点击跳转时，先匹配已打开标签（命中直接激活/唤醒挂起标签）；未打开则调用轻量 `verify_worktree_open_path`（检查 `.git` 存在性并确认 `common_dir` 一致，不扫 ignored），再走 M3 Part 1 `requestOpenPath` → `openRepo`。
- 挂起仓库释放 `worktreeDetail` 重查询缓存；`WorktreeWriteLease` 持有期间，关闭受影响的兄弟标签或退出应用都会被 `lockBusy` 拒绝。

## 11. 代理及配置路径迁移

- 每个 linked worktree 继续使用 `normalize_path_string(worktree_root)` 作为 `repos.json` 的 `repoSettings` 与 `workspaces` 键，移动/切换均不影响其他工作树代理配置。
- `move_worktree` Git 成功后调用 `ConfigStore::migrate_repo_path`：迁移 `recent`、`favorites`（保留自定义名称）、`openTabs`、`activeTabPath`、`workspaces`（含未知扩展字段）与 `repoSettings`（含 `proxy` 与未知扩展字段）；目标路径已存在对应条目时拒绝覆盖并记录 `skippedConflicts`；若配置写入失败（例如未来版本 `version > 1`），返回 `Ok` 且标记 `configMigrationFailed: true` 告知部分成功，绝不误报 Git 移动未执行。
- `remove_worktree` 成功后调用 `ConfigStore::remove_stale_repo_path`：清理精确匹配的 `recent`、`favorites`、`openTabs`、`workspaces` 和 `repoSettings.proxy`，保留未知 `repoSettings.extra` 字段与所有无关仓库记录。
- 完成后前端调用只读 `get_repo_config` 立即同步 `repoConfigStore`，避免防抖保存用旧状态覆盖迁移结果。

## 12. 分支占用与上下文菜单集成

- `Sidebar.tsx` 与 `WorktreesSection.tsx` 共享 `["repo", repoId, "worktrees"]` 查询缓存。
- 本地分支被其他工作树检出时显示 `WT` 徽章与完整路径 Tooltip，隐藏/禁用 Switch 与 Delete，提供跳转打开对应工作树的按钮及以该分支为起点创建新分支工作树的入口；`apply_ref_action` 后端在共享引用写锁下再次独立校验占用状态。
- 远程跟踪分支提供 **Create worktree tracking ...** 快捷入口；Commit Graph 右键菜单与 `CommitDetailPane` 头部均提供 **Create Worktree...**（预填提交 OID，可建新分支或 Detached HEAD）。

## 13. 跨工作树刷新机制

- `refreshRelatedWorktrees(client, sourceRepoId, full)` 会刷新源仓库本身，并按 `info.commonDir` 查找其他已打开标签：
  - 若兄弟标签当前处于 **Active**，立即执行 `refreshRepo`；
  - 若兄弟标签处于 **Suspended**，仅标记 `pendingRefresh: true`，不唤醒后台重查询，切回时由 `useRepoWatch` 统一补刷。
- 已接入 `WorktreesSection`、创建/锁定/解锁/移动/移除/Prune、`RefDialog`、`ChangesPanel` 提交/Amend、`StashGroup`、`SyncControls`、`CommitOperationDialog` 和 `App.tsx` 的 `repo://rebase` 事件。
- `watcher.rs` 新增对 `<common_dir>/worktrees` 的非递归监听，可捕捉外部增删移/prune 目录变化；外部 lock/unlock 可通过窗口焦点或 `F5` 刷新立即感知。

## 14. Git 2.30 兼容策略

- 列表优先执行 `git worktree list --porcelain -z`（Git 2.36+），遇到不支持 `-z` 的错误自动回退至 `git worktree list --porcelain`，并通过 `unquote_git_path` 正确还原 C 转义与 CRLF 行尾。
- 起点校验使用 `--end-of-options`（Git 2.24+），路径使用 `--`，锁理由使用 `--reason=<val>`，均兼容 Git 2.30+。
- Prune 默认遵循 `gc.worktreePruneExpire`（未配置时为 `3.months.ago`），在预览与执行时均显式传入 `--expire=<policy>`。勾选立即清理会覆盖配置并使用 `now`。

## 15. 初次交付的自动化测试结果（复验见第 20 节）

环境：Linux x86_64、Git 2.43.0、Rust stable、Node.js + pnpm + Vitest。

基线：`b06c717`（Linux Rust 252、Windows Rust 248、前端 21 文件 137 项）。

| 检查项 | 结果 |
| --- | --- |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | 通过（零告警） |
| `NO_PROXY='*' no_proxy='*' cargo test --workspace --locked` | **268 项通过**（+16） |
| `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=true NO_PROXY='*' no_proxy='*' cargo test --workspace --locked` | **268 项通过** |
| 隔离系统/全局 Git 配置 + `user.useConfigOnly=true` + `NO_PROXY='*' no_proxy='*'`（`worktree`、`proxy_network`、`submodule_proxy`） | **14 项通过**（6 + 6 + 2） |
| `cargo build --workspace --locked` | 通过 |
| `pnpm typecheck` | 通过 |
| `pnpm test` | **22 个测试文件，142 项通过**（+5） |
| `pnpm build` | 通过（`WorktreesSection` 13.29 kB / gzip 3.87 kB；`WorktreeDetailDialog` 14.64 kB / gzip 3.80 kB；`WorktreeDialogs` 28.06 kB / gzip 6.39 kB） |
| `pnpm tauri build --bundles deb` | 通过（`Tine_0.1.0_amd64.deb`，8.98 MiB） |
| `git diff --check` | 通过 |

Rust 测试明细：`tine_lib` 31（新增 `worktree_write_lease_coordinates_shared_common_dir_and_path_reservations` 与 `migrate_and_remove_worktree_paths_preserve_conflicts_and_unknown_fields`）、`tine_git` lib 93（新增 `worktree` parse/path 单元 8 项）、`commit_operation` 28、`conflict` 32、`history` 16、`integration` 25、`proxy_network` 6、`rebase` 17、`submodule` 12、`submodule_proxy` 2、`worktree` 6（覆盖普通/多工作树/从 linked 反查/独立 HEAD 与 Index/4 种创建模式/`--no-track`/占用与同名冲突/中文空格方括号与前导 `-`/非空与 `.git` 保护/取消/锁定与前导 `-` 理由及无理由/移动/移除保留分支/脏文件与嵌套 ignored 保护/冲突与进行中操作保护/Detached 独有提交保护/已初始化子模块保护/缺失与 Prunable/锁定保护与 Prune 过期快照/同 OID 换分支过期快照/bare 与 unborn 仓库/12+ linked worktree 枚举与 legacy porcelain 对照）。

前端 Vitest 新增：`src/lib/worktreeModel.test.ts`（4 项）与 `src/lib/repoRefresh.test.ts` 扩展（1 项，验证 `refreshRelatedWorktrees` 协同刷新与挂起保护及 `worktreeDetail` 挂起清理）。

## 16. 初次交付的真实桌面验证结果（Linux Xvfb + 解包 DEB）

直接解包 `target/release/bundle/deb/Tine_0.1.0_amd64.deb` 并运行 `usr/bin/tine`，在 `xvfb-run` + `dbus-run-session` + 隔离 `XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_CACHE_HOME` + 临时 Git 仓库 + XTest 鼠标/键盘事件下验证：

| 场景 | 验证方式 | 结果 |
| --- | --- | --- |
| 普通仓库显示主工作树 | Xvfb 桌面截图 | 通过：`repo-single` 显示 `WORKTREES 1`、`main MAIN` 绿点 |
| 12 个 linked worktree 列表 | Xvfb 桌面截图 | 通过：`repo-multi` 显示 `WORKTREES 13`，含 clean/dirty/ignored/locked（锁图标）/missing（警告图标）/detached @ SHA/中文空格路径 `wt-07-unicode 中文` |
| 分支占用标记与独立 `WT` 徽章 | Xvfb 桌面截图 | 通过：已占用分支显示 `WT`，`free-branch` 无占用徽章，`wt-06`（detached）不占用分支 |
| WorktreeDetailDialog（ignored / locked / open-in-tab） | Xvfb 桌面点击 + 截图 | 通过：ignored 显示 `Ignored (1)` 且无 `Clean` 徽章、禁用 `Remove…`；locked 显示 `Locked: removable ssd`、`Unlock…` 可用且禁用 `Move…`/`Remove…`；已打开标签显示 `Open in Tine`、`Switch to Tab` 且禁用 `Move…`/`Remove…` |
| 创建新分支工作树并自动打开标签 | Xvfb 真实点击创建 + 落盘与 `repos.json` 校验 | 通过：`repo-multi-wt-ui-new` 在磁盘创建并检出 `[wt-ui-new]`，自动打开为第 3 个独立标签并写入 `repos.json` 的 `recent`/`openTabs`/`workspaces` |
| 双击打开 linked worktree 与代理隔离 | Xvfb 双击 + 截图 + `repos.json` | 通过：`wt-01-clean` 独立标签显示 `Direct`（禁用代理），`repo-multi` 保留 `Proxy`（`http://127.0.0.1:7890`），主工作树标记 `MAIN OPEN` |
| PruneWorktreesDialog 预览 | Xvfb 点击 + 截图 | 初次交付时界面显示 `3.months.ago`，实际命令未应用保留期限。修复和复验见第 20 节 |
| `960×640` 小窗口布局 | X11 `XMoveResizeWindow(960, 640)` + 截图 | 通过：弹窗内部滚动条正常、长路径自动换行、顶部标题与底部 `Close` 固定可用 |
| 关闭全部标签后资源释放 | `Ctrl+W` ×2 + `/proc` 采样 | 通过：回到欢迎页，`tine-watch=0`、`tine-walk=0`、常驻 `git` 子进程为 `0` |

**未在桌面 UI 中单独点击留影、但已由自动化测试完整覆盖的场景**：
- `Lock` / `Unlock` / `Move`（含 `repos.json` 迁移与冲突保护）/ `Remove`（干净移除与保留分支）/ `Prune` 实际确认执行与过期快照拒绝：已由 `crates/tine-git/tests/worktree.rs`、`src-tauri/src/state.rs` 与 `src-tauri/src/config.rs` 覆盖。
- 外部 `git worktree lock` + `F5` 在 `run_pass4` 中已实际执行且磁盘状态正确，但因 Xvfb 下启用 `WEBKIT_DISABLE_COMPOSITING_MODE=1` 时 `import -window root` 出现静态帧未重绘（pass 6 移除该环境变量后弹窗渲染正常），未保留对应刷新后截图。
- 真实 Windows / macOS 桌面运行、`JobObject`、`CREATE_NO_WINDOW` 及 Git 2.30 实机未在本次 Linux 开发环境中实测。
- 远程仓库推送后的 Windows CI 结果待主 Agent 独立复验与推送后确认。

## 17. 多工作树性能与资源观察

环境：Linux x86_64、Git 2.43.0、临时仓库与解包 DEB release 二进制（单次短时测量，结果随硬件与仓库规模波动）。

### Git 工作树探测耗时
| 场景 | `worktree list --porcelain -z` | 全量状态探测 |
| --- | ---: | ---: |
| 1 个工作树（普通仓库） | 1.40 ms | 1.11 ms |
| 13 个工作树（1 主 + 12 linked） | 1.88 ms（桌面夹具 1.17 ms） | 串行 26.11 ms / 并发上限 4 为 **9.78 ms**（**2.67×** 加速） |

### 桌面端进程资源（解包 DEB release 二进制，不含 WebKit 子进程 RSS）
| 状态 | Tine 主进程 RSS | 线程数 | `tine-watch` | `tine-walk` | 直接 `git` 子进程 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 启动后（2 标签，13 工作树） | 192.6 MiB | 27 | 1 | 1 | 0 |
| 切换到 `repo-single` 标签 | 193.1 MiB | 27 | 1 | 1 | 0 |
| `repo-multi` 按 `F5` 刷新后 | 193.5 MiB | 27 | 1 | 1 | 0 |
| 关闭全部标签后 | 193.6 MiB | 25 | 0 | 0 | 0 |

说明：未打开的工作树不创建常驻 watcher、线程或 Git 子进程；`ignored` 文件、子模块与分离 HEAD 独有提交检查仅在打开详情和写入前按需执行。

## 18. 跨平台兼容性

- 路径规范化与比较复用 `simplify_path_key`（移除 Windows `\\?\` 并保留 `\\server\share` UNC），在 Windows 上大小写不敏感匹配；校验层拒绝 `.git.`、`GIT~1`、`..`、控制字符与符号链接逃逸。
- 全部 Git 命令通过独立 argv 调用，兼容 Windows 空格/中文路径与 `core.autocrlf=true`（已全量验证）。
- `create_worktree` 子进程回收复用 `process_wrap`（Unix `ProcessGroup` / Windows `CreationFlags(0x0800_0000)` + `JobObject` + `KillOnDrop`）。
- macOS 路径（如 `/var` → `/private/var`）由 `normalize_existing_or_parent` 基于最深已存在祖先 `canonicalize` 兼容。

## 19. 已知限制和未验证事项

- **未在 Windows / macOS 真机与 Git 2.30 实机复测**（Linux x86_64 + Git 2.43.0 开发环境）。
- **外部锁状态实时监听**：`watcher.rs` 非递归监听 `<common_dir>/worktrees`（避免为 N 个未打开工作树挂递归监听），外部 `git worktree lock/unlock` 修改子目录内 `locked` 文件需通过窗口重新聚焦或 `F5` 刷新同步。
- **部分成功恢复**：`Move` 成功后若 `repos.json` 处于只读或未来版本（`version > 1`），Tine 会保留原配置文件并返回部分成功提醒，用户需在打开新路径后手动核对代理与收藏设置。
- **无 `--force` 与高级修复**：本阶段不提供强制删除、自动删除关联分支、后台自动 prune 或 `git worktree repair` 修复工具。
- **Prune 提示文案**：`discover.rs` 中警告文案包含反引号（`` `git worktree prune` ``），不影响语义，后续可做纯文本润色。


## 20. 2026-12-23 独立复验

基线为 `b06c717`，初次交付为 `9886d3e` 至 `07719d6`。以下结果来自隔离的临时仓库和 XDG 配置，使用 Linux x86_64、Git 2.43.0。

### 修复与回归测试

- **移除时保护本地文件**。实测 `git worktree remove` 会删除带有 `assume-unchanged` 标记的已修改文件。详情与执行前检查 `git ls-files -v -z`，只要磁盘上存在标记为 `assume-unchanged` 或 `skip-worktree` 的文件就拒绝移除。稀疏检出中未落盘的文件不触发此限制。无法核验状态时也会阻止移除。
- **清理期限与预览一致**。单独运行 `git worktree prune` 会选中刚断开的工作树，即使 `gc.worktreePruneExpire=never`。修复后显式传递策略，策略或候选变化会让旧确认失效。预览无法完整解析时中止，执行后只统计 Git 实际报告的记录。
- **工作树身份与嵌套目录**。检查 linked worktree 管理记录中的 `gitdir` 是否指回对应的 `.git` 文件。两个工作树互换指针后，拒绝从管理界面打开、移动或移除异常目录。外层目录包含同一仓库的其他工作树时，也会阻止移动和移除。
- **过期请求**。创建时在取得写锁后重新解析起始提交、目标路径和分支，并与已确认的预览核对。详情快照加入 Git 状态原始输出的摘要，未跟踪文件更名后即使数量相同也需重新确认。该摘要不包含文件内容。
- **缺失工作树路径**。Windows 首轮 CI 暴露了路径冲突漏判。创建目标和已登记的缺失工作树均从最深的现有祖先目录解析规范路径，避免父目录别名导致重复登记。保留 Windows 冲突断言，并增加 Unix 父目录符号链接回归测试。
- **移动对话框**。目录选择器让用户选择父目录，自动附加原目录名。可编辑最终路径。移动和移除后的提示补充配置迁移警告。

### 桌面操作与实测

| 场景 | 复验结果 |
| --- | --- |
| 在侧栏和提交图右键菜单创建 | 两个入口均成功创建并切换到独立标签。切回主标签后，界面动作状态与后端 IPC 均拒绝移除已挂起的工作树。 |
| 锁定、解锁与 F5 | 界面锁定和解锁成功。外部执行 `git worktree lock --reason external` 后按 F5，详情显示外部锁定原因，并可解锁。 |
| 移动及移除 | 移动到含空格和中文的路径，确认独立代理设置和未知扩展字段迁移。移除后原分支仍存在。 |
| 清理离线记录 | 默认预览排除刚离线的记录。勾选立即清理后仅出现一项，确认后记录移除，分支保留。 |
| 多工作树 | 恢复 10 个标签后，主仓库和 12 个 linked worktree 均正确识别。单次桌面 IPC 列表读取约 16 ms，打开详情成功。 |

### 本地检查

- Rust 默认配置和 `core.autocrlf=true` 两轮各通过 274 项。隔离系统和全局 Git 配置、开启 `user.useConfigOnly` 并设置 `NO_PROXY=*` 和 `no_proxy=*` 后，12 项工作树测试与 8 项网络代理相关测试通过。
- 前端 22 个测试文件共 143 项通过。Rustfmt、Clippy、类型检查、工作区构建、前端生产构建及 `git diff --check` 均通过。
- 重新构建 8.99 MiB 的 Linux DEB，解包启动后在 960×640 窗口确认侧栏显示 13 个工作树及中文目录名，打开详情核对独立 Git 目录、共享目录、分支和提交。
- Windows 与 macOS 真机桌面、Git 2.30 实机及物理移动硬盘离线场景仍未实测。离线测试通过将临时工作树目录移至其他路径模拟。
