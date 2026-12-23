# Tine M3 Part 2：每仓库 HTTP/HTTPS 代理配置

> 完成日期：2026-12-23<br>
> 基线：`ca5f10c`（M3 Part 1 多仓库工作区完成）<br>
> 范围：仅 M3 Part 2。Submodule / Worktree 管理 UI / LFS / SSH 代理 / SOCKS / PAC / 内置 NTLM / 全局设置中心 / 主题 / i18n / 自动更新等不在本阶段范围内。

## 1. 功能范围

- **三种每仓库代理模式**：
  - `followSystem`（默认）：跟随系统环境变量与现有 Git 配置。
  - `disabled`：禁用 HTTP/HTTPS 代理，直连目标仓库。
  - `custom`：为当前仓库指定自定义 HTTP/HTTPS 代理（如 `http://127.0.0.1:7890`、`http://localhost:3128`、`https://proxy.example.com:8443`、`http://[::1]:7890`）。
- **配置持久化**：复用 M3 Part 1 在 `repos.json` 中预留的 `repoSettings.<canonicalRepoPath>.proxy`，保持原有原子写、备份、迁移、未来版本保护和未知字段保留。
- **网络命令注入**：在 `tine-git` 中封装 `ProxyMode`、`ProxyConfig`、`ProxyCommandSpec` 与 `build_proxy_command_spec`，覆盖 Fetch、Pull、Push 以及连接测试使用的只读 `git ls-remote`。
- **仓库网络设置 UI**：通过顶部同步栏代理状态按钮或仓库标签右键菜单 **Network / Proxy Settings…** 打开，支持模式切换、自定义 URL 实时校验、保存、取消（含未保存修改确认）、恢复默认、多 remote 选择、只读连接测试、超时/主动取消以及 960×640 小窗口适配。
- **安全与脱敏**：拒绝在自定义代理 URL 中嵌入用户名/密码，禁止非 HTTP(S) 协议和控制字符/注入字符，绝不禁用 TLS 证书校验，全面加强 URL 凭据、查询参数、授权头与 `Bearer`/`Basic` 令牌脱敏。

## 2. 架构与数据流

```mermaid
flowchart LR
    UI["SyncControls / RepoTabBar<br/>RepoNetworkDialog"] -->|"invoke"| CMD["src-tauri::commands::config<br/>get/set_repo_proxy_config<br/>test_repo_proxy"]
    SYNC["src-tauri::commands::sync_remote"] -->|"spawn_blocking 快照"| CFG["ConfigStore<br/>(repos.json)"]
    CMD -->|"spawn_blocking 原子更新"| CFG
    CMD -->|"test_proxy_connection"| NET["tine-git::cli::network<br/>(ls-remote / sync_with_proxy)"]
    SYNC -->|"sync_with_proxy"| NET
    NET --> PROXY["tine-git::cli::proxy<br/>校验 / 传输分类 / 注入计划 / 脱敏"]
    PROXY --> GIT["仅当前网络 Git 子进程<br/>-c http.proxy=... -c remote.<name>.proxy=...<br/>env_remove(HTTP(S)_PROXY / ALL_PROXY / NO_PROXY)"]
```

- **职责分层**：
  - `crates/tine-git/src/cli/proxy.rs`：代理模式、配置模型、严格 URL 校验、JSON 解析、传输协议分类、子进程参数/环境注入计划与统一脱敏。
  - `crates/tine-git/src/cli/network.rs`：`sync_with_proxy`、`test_proxy_connection` / `test_proxy_connection_with_timeout`、有效 URL 解析、多信号网络错误分类与进程树清理。
  - `src-tauri/src/config.rs`：原子更新 `repoSettings[path].proxy`、在常规工作区防抖保存时保留权威 `repoSettings` 与未知扩展字段。
  - `src-tauri/src/commands/config.rs` & `mod.rs`：通过 `repoId` 解析真实仓库身份、后端独立校验、任务启动时读取一致快照。
  - `src/lib/proxyModel.ts` & `src/features/sync/repoNetworkState.ts` & `RepoNetworkDialog.tsx`：前端校验镜像、异步序号保护状态机、对话框与同步栏状态提示。

## 3. 配置格式

复用 `repos.json`（version `1`），无需新增独立配置文件：

```json
{
  "version": 1,
  "repoSettings": {
    "/absolute/path/to/repo-a": {
      "proxy": {
        "mode": "custom",
        "url": "http://127.0.0.1:7890"
      }
    },
    "/absolute/path/to/repo-b": {
      "proxy": {
        "mode": "disabled"
      }
    }
  }
}
```

- 配置键使用与 `openTabs` / `workspaces` 一致的 `normalize_path_string(repo_path)` 规范化路径（普通仓库与 linked worktree 使用工作区路径，bare 仓库使用 Git 目录）。
- linked worktree 保持与主仓库不同的 `repoId` 与 `config_key()`，可独立配置不同代理。
- `followSystem` 为默认状态：保存或“恢复默认”时会移除 `repoSettings.<path>.proxy`；若该仓库条目没有其他未知扩展字段，则一并移除空对象。
- 若 `repos.json` 中存在 M3 Part 1 预留字段或未知未来字段（如 `{ "mode": "future-http-proxy" }`、顶层扩展键、`workspaces` 扩展键或 `repoSettings.<path>` 其他扩展键），读取与常规保存时均原样保留；同时，遇到无法识别或无效的已保存 `proxy` 值时，UI 显示明确警告，且对 HTTP(S) 网络操作显式报错阻止，避免静默走错网络路径。

## 4. 三种模式的行为与优先级

基于真实 Git 2.43.0 子进程实测验证（含 `http.proxy`、`http.<origin>.proxy`、`http.<url>.proxy`、`http.<redirected-url>.proxy`、`http.<pushurl>.proxy`、`GIT_CONFIG_COUNT`、`HTTP_PROXY`、`HTTPS_PROXY`、`http_proxy`、`https_proxy`、`ALL_PROXY`、`all_proxy`、`NO_PROXY`、`no_proxy`）：

| 模式 | Git CLI 参数注入 | 子进程环境变量调整 | 实际优先级与行为 |
| --- | --- | --- | --- |
| `followSystem`（默认） | 无 | 无 | 保留原有 Git 配置与系统环境变量行为 |
| `disabled` | `-c http.proxy=`<br>`-c remote.<name>.proxy=` | 移除 `HTTP_PROXY`、`HTTPS_PROXY`、`http_proxy`、`https_proxy`、`ALL_PROXY`、`all_proxy`、`NO_PROXY`、`no_proxy` | 覆盖 `http.proxy`、`http.<url>.proxy`、`http.<redirected-url>.proxy`、`http.<pushurl>.proxy`、`remote.<name>.proxy`、`GIT_CONFIG_*` 与全部代理环境变量，强制直连 |
| `custom` | `-c http.proxy=<url>`<br>`-c remote.<name>.proxy=<url>` | 同上，全部移除 | 覆盖上述所有 Git 代理配置与环境变量；移除 `NO_PROXY`/`no_proxy` 可避免 libcurl 忽略显式指定的自定义代理 |

### 实测发现的关键细节

1. 仅传 `-c http.proxy=` 或 `-c http.proxy=<url>` **无法覆盖**仓库或全局中的 `http.<url>.proxy` 与 `remote.<name>.proxy`。
2. `-c remote.<name>.proxy=<value>`（包括空值 `""`）优先级高于 `http.proxy`、`http.<origin>.proxy`、`http.<url>.proxy`、重定向目标的 `http.<redirected-url>.proxy`、`pushurl` 对应的 `http.<pushurl>.proxy` 以及 `GIT_CONFIG_COUNT` 环境变量配置。
3. 即使传了 `-c remote.<name>.proxy=<url>`，环境中的 `NO_PROXY` / `no_proxy`（如 `127.0.0.1`）仍会导致 libcurl 绕过自定义代理直连；因此在 `custom` 模式下同时移除 `NO_PROXY` / `no_proxy` 是必要的。
4. 仅当操作对应的有效 URL（通过 `git ls-remote --get-url -- <remote>` 或 `git remote get-url --push --all -- <remote>` 解析，包含 `insteadOf`/`pushInsteadOf`）中存在 `http://` 或 `https://` 时才注入代理参数和清理环境变量。SSH、`git@host:path`、`git://`、`file://` 与本地路径保持原有 Git 行为。
5. 所有注入仅使用 `-c` 参数（兼容最低 Git 2.30，不依赖 Git 2.31 才引入的 `GIT_CONFIG_COUNT`），不通过 shell 拼接，也不修改全局 Git 配置、`.git/config` 或 Tine 进程环境变量。

## 5. 配置生命周期与并发保护

- **后台线程读写**：`get_repo_proxy_config`、`set_repo_proxy_config`、`load_repo_config`、`save_repo_config` 与 `sync_remote` 启动时的代理快照读取均在 `spawn_blocking` 中执行，不阻塞主线程或 Tokio 异步工作线程。
- **防并发与旧快照覆盖**：
  - `ConfigStore` 通过互斥锁串行化所有读写，继续使用临时文件 + `fsync` + 原子 `rename`（Unix 额外目录 `fsync`）。
  - 专用命令 `set_repo_proxy_config` 仅更新目标仓库的 `repoSettings[path].proxy`，保留其他仓库设置与所有未知扩展字段。
  - 常规工作区防抖保存（`save_repo_config`）在后端调用 `save_preserving_repo_settings`，强制保留后端当前权威的 `repoSettings`、顶层未知字段及 `workspaces` 未知字段，杜绝 350ms 防抖旧快照覆盖刚保存的代理配置。
- **运行中任务快照**：`sync_remote` 在获取每仓库写锁后、启动 Git 子进程前读取一次代理配置快照；已启动的网络任务不受后续修改影响，修改保存后的下一次网络操作立即使用新配置。
- **未来版本与失败降级**：当 `repos.json` 为未来版本（`version > 1`）或读取/备份失败时，`canSave` 返回 `false` 并给出说明，保存按钮禁用且后端拒绝写入，避免破坏新版本文件。保存失败时保留用户草稿并展示脱敏后的错误提示。

## 6. 多仓库隔离与并发策略

- 每个仓库拥有独立的 `repo_id`、`config_key()` 与写锁；代理状态从不写入全局状态或共享环境变量。
- 不同仓库可并发执行 `Fetch`、`Pull`、`Push` 或 `ls-remote`，各自使用不同的代理或直连策略，互不干扰。
- 切换仓库标签不会中断已在后台执行的网络同步任务，也不会把其他仓库的配置或异步连接测试结果串台显示（`RepoNetworkDialog` 按 `repoId` 挂载并通过 `loadSeq`/`saveSeq`/`testSeq` 丢弃过期响应）。
- 关闭仓库或弹窗时会中止进行中的 `ls-remote` 测试并回收子进程树；保持原有写入中拒绝关闭标签及退出保护机制。

## 7. 凭据处理与日志脱敏

- **不内置凭据管理与 NTLM 协议**：继续完全复用系统 Git、Credential Manager 与 SSH Agent。
- **禁止明文代理凭据**：自定义代理 URL 若包含 `@`（用户名、密码或 Token），前后端均直接拒绝保存，并在错误说明中引导使用无凭据的本地转发代理。错误消息绝不回显原始敏感输入。
- **严格 URL 校验**：仅允许 `http://` 与 `https://`；拒绝空白字符、控制字符（校验先于任何裁剪）、反斜杠、前导 `-`、路径（除单独 `/` 外）、查询参数 `?`、片段 `#`、主机中的 `%` 编码、非 ASCII 主机名（提示使用 Punycode）、非法 IPv4/IPv6、端口 `0` 或 `> 65535` 及长度超过 2048 的输入。
- **全链路脱敏**：`tine_git::cli::proxy::redact_text` 与前端 `redactSensitiveText` 覆盖：
  - 同一行/同一 token 中出现的一个或多个 `scheme://user:pass@host`（含密码本身带 `@` 的情况）
  - URL 查询参数与片段值（替换为 `?…`）
  - `Authorization:` 与 `Proxy-Authorization:` 响应/请求头值
  - `Bearer <token>` 与类似凭据的 `Basic <token>`（同时保留 `"HTTP Basic authentication failed"` 等普通文本）
  - `ProxyConfig` 自定义 `Debug` 实现、`CommandLogStore::record` 入库兜底、Git 进度事件、错误 `message`/`command`/`stderr`、前端错误横幅/Toast/详情与复制诊断信息。
- **TLS 安全**：绝不设置 `http.sslVerify=false` 或修改用户证书配置。

## 8. 测试连接（只读 `git ls-remote`）

- 仅允许选择当前仓库已配置的 remote，后端再次通过 `check-ref-format` 与 `list_remotes` 校验，拒绝任意 URL 或命令行参数注入。
- 测试使用当前表单草稿，不自动保存，不获取仓库写锁，不改变工作区、暂存区、分支或本地 refs。
- 设置 `LC_ALL=C`、`LANG=C`、`GIT_TERMINAL_PROMPT=0`、`GIT_OPTIONAL_LOCKS=0`、`GCM_INTERACTIVE=never` 与 `stdin(null)`，避免终端交互阻塞或弹窗凭据输入。
- stdout 按流读取并仅记录是否存在非空白字节以判断空仓库（`emptyRepository`），不缓存也不在 UI 中展示远程 refs 列表。
- stderr 最多保留 64 KiB，丢弃截断行，在展示或记录前脱敏；默认超时 15 秒；支持主动取消，超时或取消后通过 `ProcessGroup`（Unix）/ `JobObject`（Windows）+ `KillOnDrop` 回收整个子进程树。
- 对非 HTTP(S) remote（SSH、`git@host:path`、`git://`、`file://`、本地路径），UI 展示明确适用范围提示，后端不注入代理参数并使用默认传输测试。
- 无 remote 时展示合理空状态，仍允许预先配置和保存代理。

## 9. 企业内网、TFS 与 NTLM 本地代理示例

### 场景 A：GitHub 等外部仓库走本地 HTTP 代理
- 在对应仓库点击顶部 **Net**（或标签右键 **Network / Proxy Settings…**）。
- 选择 **Custom HTTP / HTTPS proxy**，填入 `http://127.0.0.1:7890`（IPv6 示例 `http://[::1]:7890`）。
- 选择 `origin` 点击 **Test Connection**，确认返回 `Connected` 后保存。

### 场景 B：公司内网 TFS / Azure DevOps Server 直连
- 即使系统或全局 Git 已配置 `HTTP_PROXY` / `http.proxy`，在内网仓库选择 **Disable proxy (direct connection)** 即可对该仓库的所有 HTTP(S) Git 操作强制直连，不影响其他外网仓库。

### 场景 C：需要 NTLM 认证的企业代理
- Tine 不内置 NTLM 协议，也不保存代理用户名/密码。
- 在本机运行无凭据的本地转发代理（如 CNTLM、Px 等，由用户在本地完成企业代理认证并监听 `127.0.0.1:<port>`）。
- 在 Tine 对应仓库选择 **Custom HTTP / HTTPS proxy**，填入无凭据本地地址（例如 `http://127.0.0.1:3128`）。

## 10. 错误分类与排查

| 分类 (`NetworkErrorKind`) | 常见触发特征 | 排查建议 |
| --- | --- | --- |
| `invalidProxyUrl` | 非 HTTP(S) 协议、带凭据、非法端口/主机/控制字符 | 使用 `http://host:port` 或 `https://host:port`，移除用户名密码与多余路径 |
| `proxyConnectionFailed` | 代理端口拒绝连接、CONNECT 隧道失败或代理返回 502/503/504 | 确认本地或公司代理进程正在运行、监听地址与端口正确 |
| `proxyAuthFailed` | HTTP 407 / `Proxy Authentication Required` / `CONNECT tunnel failed, response 407` | 若为企业 NTLM 环境，请改为指向无凭据本地转发代理 |
| `dnsResolutionFailed` | `Could not resolve proxy` 或 `Could not resolve host` | 检查代理主机名、远程域名、DNS 与 VPN 状态 |
| `timeout` | 请求超过 15s 超时或 curl/git 超时错误 | 检查代理连通性、内网 VPN 或防火墙规则 |
| `tlsError` | 自签名证书、缺失根证书、SChannel/GnuTLS 校验失败 | Tine 不会禁用 TLS 校验，请将企业根证书加入系统信任库或配置 `http.sslCAInfo` |
| `authFailed` | HTTP 401、认证失败、无可用凭据或 SSH publickey 失败 | 检查系统 Credential Manager、PAT 有效期或 SSH Agent |
| `permissionDenied` | HTTP 403 / `Forbidden` / `Access denied` | 确认当前账号对该仓库有读写权限 |
| `repositoryNotFound` | HTTP 404 / `repository ... not found` | 检查 remote URL 拼写与仓库是否存在 |
| `cancelled` | 用户主动取消或关闭弹窗/标签 | 可重新发起测试 |

## 11. 测试覆盖与实际结果

### 11.1 自动化检查与测试数量

基线为 `ca5f10c`（Linux Rust 207、Windows Rust 203、前端 117）。本次结果（Linux x86_64、Git 2.43.0）：

| 检查项 | 结果 |
| --- | --- |
| `cargo fmt --all -- --check` | 通过 |
| `cargo clippy --workspace --all-targets --locked -- -D warnings` | 通过（零告警） |
| `cargo test --workspace --locked`（默认 Git 配置） | **224 项通过**（+17） |
| `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=true cargo test --workspace --locked` | **224 项通过** |
| `cargo build --workspace --locked` | 通过 |
| `pnpm typecheck` | 通过 |
| `pnpm test` | **20 个测试文件，127 项通过**（+10） |
| `pnpm build` | 通过（`RepoNetworkDialog` 独立懒加载 chunk 22.10 kB / gzip 5.92 kB） |
| `pnpm tauri build --bundles deb` | 通过（`Tine_0.1.0_amd64.deb`，8.03 MiB） |
| `git diff --check` | 通过 |

Rust 测试明细：`tine_lib` 27、`tine_git` lib 73、`commit_operation` 28、`conflict` 32、`history` 16、`integration` 25、`proxy_network` 6（新增离线集成测试，内嵌真实 `git-http-backend` 与本地 HTTP 转发 / 407 / 挂起代理）、`rebase` 17。

新增测试覆盖：
- Rust 单元：`cli::proxy`（模式、IPv4/IPv6/localhost/无端口、非法协议/端口/凭据/控制字符/注入、命令注入 Spec、传输分类、JSON 解析与无效值保留、URL/Header/Bearer/Basic/Debug 脱敏）、`cli::network`（全部网络错误分类、流式 stdout 空仓库检测）、`config`（未知字段保留、防旧快照覆盖、未来版本禁止写入、并发写入无丢失）、`state`（linked worktree 独立 `config_key`）。
- Rust 集成（`crates/tine-git/tests/proxy_network.rs`）：跟随模式继承、禁用模式绕过 `http.proxy`/`http.<url>.proxy`/`remote.<name>.proxy`、自定义模式覆盖并实际经过指定代理、3 仓库并发代理+直连隔离、真实 `git-http-backend` 上空仓库 `ls-remote` + Push + Fetch + Fast-forward Pull 全流程、端口不可达/407/超时/主动取消/无效已保存配置/未配置 remote 拒绝、local 与 `file://` 不受不可达代理影响、独立子进程验证隔离 `GIT_CONFIG_GLOBAL` 与 `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/`NO_PROXY` 且配置文件字节未改动。
- 前端 Vitest：`src/lib/proxyModel.test.ts` 与 `src/features/sync/repoNetworkState.test.ts`（默认状态、模式切换、实时校验、保存/取消/恢复默认、无效配置修复、保存失败保留草稿并脱敏、仓库配置隔离与未知字段保留、只读与加载失败禁用保存、异步过期结果忽略、取消测试）。

### 11.2 真实桌面验证（Linux Xvfb）

使用 Release 二进制（`target/release/tine`）在 `xvfb-run` + `dbus-run-session` + 隔离 `XDG_CONFIG_HOME` + 真实临时仓库 + `git-http-backend` + 本地模拟代理环境下通过 XTest 交互并核对截图与服务端命中记录：

1. **首次桌面验证发现并修复的真实渲染问题**：最初将 `flex flex-col` 直接放在原生 `<dialog>` 上且在 `<form>` 使用 `flex-1` 时，WebKit2GTK 将对话框主体折叠为 0px。将 `<dialog>` 恢复为块级容器并把 `flex max-h-[calc(100vh-2rem)] flex-col` 移至内部包装层后，1360×860 与 960×640 下均完整清晰渲染。
2. **三仓库切换与状态提示**：`repo-a`（custom `PROXY_A`）显示蓝色 `Proxy`、`repo-b`（disabled，本地配置指向 `PROXY_C`）显示琥珀色 `Direct`、`repo-c`（follow，本地配置指向 `PROXY_C`）显示 `Net`，`Ctrl+1/2/3` 切换无串仓。
3. **真实 `ls-remote` 路由核对**：
   - `repo-a` 点击 Test Connection → 命中 `PROXY_A` 与 `ORIGIN`（未命中 `PROXY_C`），显示 `Connected 25 ms`。
   - `repo-a` 切换 remote 为 `ssh-upstream` → 显示 SSH 不适用提示并明确无代理注入。
   - `repo-b` 点击 Test Connection → 仅命中 `ORIGIN`（绕过 `PROXY_C`）。
   - `repo-c`（follow）点击 Test Connection → 命中 `PROXY_C` 与 `ORIGIN`，显示 `Connected 9 ms`。
   - 在 `repo-c` 切换到自定义代理并触发 `PROXY_407` 与 `PROXY_STALL` 请求时，服务端日志确认分别命中 `PROXY_407` 与 `PROXY_STALL`（注：该轮在软件 GL 模式下 `import -window root` 对后半段发生了静态帧复用，因此 407/spinner 画面未从该轮截图中单独留影，已在后续关闭/保存/重启轮次确认画面更新）。
4. **无 remote、保存、未保存保护与重启恢复**：在无 remote 的三仓库场景中，`repo-c` 正确展示无 remote 空状态并禁用 Test Connection；切换为 Disable proxy 并保存后，顶栏立即变为 `Direct`、右下角弹出保存提示、`repos.json` 持久化且保留 `repo-a`/`repo-b`；重开修改后按 `Escape` 触发内联 `Discard unsaved proxy changes?` 保护且未修改磁盘文件；终止并重启 Tine 后，`repo-c` 恢复为 `Direct`、`repo-a` 恢复为 `Proxy`。
5. **960×640 小窗口**：主窗口顶栏与 `Network & Proxy Settings` 对话框均完整显示、无裁切。

### 11.3 首次交付时未验证的事项

下列记录对应 `216770f`，后续复验见第 14 节。

- 未在 Windows / macOS 真机桌面环境实测界面、系统 Credential Manager、`JobObject` 与 `CREATE_NO_WINDOW`。
- 未在远程 Windows CI 上运行本次新增测试（Windows Rust 基线为 203，实际数量需以推送后 CI 为准）。
- 未连接真实 GitHub、公司 TFS / Azure DevOps Server 或真实 CNTLM / Px 代理进行联调。
- 桌面 Xvfb 下未对“Fetch/Pull/Push 进行中切换仓库标签”与“407/挂起取消截图留影”做单独 GUI 自动化；对应并发隔离、407、超时与取消逻辑均已由离线 Rust 集成测试与前端状态机测试覆盖。
- 尚无针对真实 HTTPS 自签名证书与真实 Proxy CONNECT 407 响应的集成测试（本机 `git-http-backend` 测试覆盖 HTTP 传输；HTTPS 407 `CONNECT tunnel failed, response 407` 与 TLS 报错已由错误分类单元测试覆盖）。

## 12. 跨平台兼容性

- 仅通过 `-c http.proxy=...` / `-c remote.<name>.proxy=...` 注入，兼容最低 Git 2.30。
- 路径规范化沿用 M3 Part 1 的 `normalize_path_string`（Windows 移除 `\\?\` 并保留 `\\server\share` UNC，兼容空格与中文）。
- `PROXY_ENV_VARS` 同时列出大写与小写变量，兼容 Unix 大小写敏感环境与 Windows 大小写不敏感环境。
- 子进程创建与回收复用 `process_wrap`：Unix 使用 `ProcessGroup::leader()`，Windows 使用 `CreationFlags(0x0800_0000)` + `JobObject`。
- `crates/tine-git/tests/proxy_network.rs` 通过 `std::net` 监听回环地址，使用 `git http-backend` 处理请求，由 Git 自行定位子命令。

## 13. 已知限制与后续可改进事项

- 不支持 SOCKS4/SOCKS5/PAC 自动代理、SSH ProxyCommand、内置 NTLM 协议与明文保存代理凭据。
- 若一个 remote 同时配置了 HTTP fetch URL 与 SSH push URL，或同时有多个不同协议的 push URL，目前按“存在任一 HTTP(S) URL 即注入代理参数”（SSH 传输本身忽略 `http.proxy` / `remote.<name>.proxy`）。
- 无法在 Tine 层绕过用户系统/企业透明网关或强制劫持代理。
- 后续可按需增加：针对每个 remote 的差异化代理覆盖、代理连接测试自定义超时配置、真实 HTTPS 本地 TLS 自签名测试夹具以及 `Command Log` 与网络测试结果的双向定位跳转。

## 14. 2026-12-23 独立复验

复验基于 `216770f`。本地使用 Linux x86_64、Git 2.43.0、真实临时仓库和回环网络服务。桌面自动化在 Xvfb 中运行 Tauri 调试程序，通过 WebView DOM 操作构建后的界面，另用 IPC 检查配置和 TLS 结果。临时脚本与测试证书均未提交。

| 场景 | 复验结果 |
| --- | --- |
| 测试过程中改地址 | 原实现允许把延迟两秒的成功结果显示在另一个需要认证的代理上。修复后，测试期间锁定草稿、重置和保存。远程地址刷新时，旧结果失效。 |
| 三仓库并发和恢复 | A 通过自定义代理执行 Fetch 时切换到 B，B 直连，C 跟随 Git 代理。服务端记录与各自模式一致。修改 A 的代理后，下一次 Fetch 命中新地址。新进程加载上轮配置并映射到等价的临时路径，三仓库模式均恢复。 |
| 失败和取消 | 桌面显示 HTTP 407，可取消挂起请求，未保存草稿不落盘。集成测试另用真实 Git 发起 HTTPS CONNECT，确认代理在握手前返回的 407 被识别为代理认证失败。 |
| TLS 信任 | 在本地启动使用自签名证书的 HTTPS 服务。默认仓库返回 `tlsError`，另一个仓库仅配置对应的 `http.sslCAInfo` 后连接成功。两者显式开启证书验证。 |
| URL 与凭据 | 带标点的模拟凭据未出现在 remote 列表、连接结果或命令日志摘要中。单测覆盖同一行 URL 与认证头、多个 URL、无协议代理、空白及超长诊断截断。 |
| 代理路由与配置 | 省略端口时显式注入 HTTP 80 或 HTTPS 443，避免本机 Git 选择 1080。补测 SSH fetch URL 搭配 HTTP push URL，以及 `NO_PROXY=*` 环境。未加载或无法读取配置时阻止 HTTP(S) 同步，避免静默改走系统代理。 |

修复后，Linux 默认配置和 `core.autocrlf=true` 各通过 228 项 Rust 测试，前端通过 129 项测试。格式检查、Clippy、类型检查、工作区构建、Vite 生产构建和 Linux deb 打包通过。Windows 与 Ubuntu 的自动化结果以对应提交的 [CI 记录](https://github.com/ghost0211/Tine/actions/workflows/ci.yml) 为准。

本轮未接入真实企业代理、TFS 或 NTLM 环境，未在 Windows 或 macOS 上执行桌面交互，也未在 Git 2.30 上复测。
