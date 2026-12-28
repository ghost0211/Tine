# Tine

[![Release](https://img.shields.io/github/v/release/ghost0211/Tine?label=Release)](https://github.com/ghost0211/Tine/releases/latest)
[![CI](https://github.com/ghost0211/Tine/actions/workflows/ci.yml/badge.svg)](https://github.com/ghost0211/Tine/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey)](https://github.com/ghost0211/Tine/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> A fast, lightweight, cross-platform Git desktop client — inspired by Fork, powered by Tauri 2, Rust, and React.

**Tine v1.1.0**（叉子的齿）是一款基于 **Tauri 2 + Rust + React** 构建的开源跨平台 Git 图形化客户端，追求大仓库下的极致响应速度与贴近日常高效工作流的交互体验。

## 核心特性

- **混合 Git 引擎**：高频只读对象与提交图遍历采用纯 Rust 的 `gix`（gitoxide），工作区状态与所有写操作统一封装系统 `git` CLI，兼顾性能与终端 100% 行为一致。
- **高性能提交图**：后端增量计算 Lane 布局 + 前端虚拟滚动，面向 10 万级提交仓库首屏秒开，支持筛选、排序与无截断快捷键搜索。
- **精细化变更管理**：结构化 Diff 视图，支持文件级、Hunk 级与行级暂存 / 取消暂存 / 丢弃，以及可配置上下文行数、忽略空白与代码折行。
- **进阶 Git 工作流**：可视化交互式 Rebase（拖拽编排与暂停恢复）、三方冲突合并解决、Cherry-pick / Revert、Blame 与单文件历史。
- **面向真实开发环境**：多仓库标签页与后台挂起、每仓库独立代理（适配企业内网 / NTLM 转发场景）、Submodule / Worktree / Git LFS 管理、原生复用系统 Credential Helper / SSH / GPG、内置透明可查的 Git Command Log 与本地脱敏诊断包。
- **现代桌面体验**：单行融合标题栏（Windows 无原生标题栏 + Linux 保留原生装饰）、4 个紧凑应用菜单（`文件` / `仓库` / `视图` / `帮助`）与 `关于 Tine` 弹窗、System / Light / Dark 语义化主题、66 个强类型命令与双语 Command Palette、可自定义快捷键、English / 简体中文双语界面，以及已正式激活的签名应用内自动更新。

## 下载与安装

前往 GitHub Releases 获取预编译安装包：

- 最新正式版：[GitHub Releases (Latest)](https://github.com/ghost0211/Tine/releases/latest)
- 全部历史版本：[All Releases](https://github.com/ghost0211/Tine/releases)

| 平台 | 官方安装包 | 说明 |
| --- | --- | --- |
| **Windows (x86_64)** | NSIS `.exe`（推荐） / `.msi` | NSIS `.exe` 支持应用内平滑自动更新（`passive` 模式） |
| **Linux (x86_64)** | `.AppImage` / `.deb` | `.AppImage` 支持应用内自动更新；`.deb` 适用于 Debian / Ubuntu |
| **macOS** | 暂未附带预编译 `.dmg` | 因 GitHub Actions macOS runner 拥堵，当前 CI 暂未提供预编译安装包；请参考下方「[快速开始](#快速开始)」从源码执行 `pnpm tauri build` 本地编译 |

### 校验安装包完整性（`SHA256SUMS.txt`）

每次发布均附带 `SHA256SUMS.txt`。将安装包与 `SHA256SUMS.txt` 下载至同一目录后执行校验：

- **Linux**：
  ```bash
  sha256sum -c --ignore-missing SHA256SUMS.txt
  ```
- **Windows (PowerShell)**：
  ```powershell
  $file = "Tine_1.1.0_x64-setup.exe"
  $actual = (Get-FileHash ".\$file" -Algorithm SHA256).Hash.ToLower()
  $expected = (Select-String -Path ".\SHA256SUMS.txt" -Pattern "  $([regex]::Escape($file))$").Line.Split(" ")[0]
  if ($actual -eq $expected) { "OK: $file" } else { throw "MISMATCH: expected $expected, got $actual" }
  ```

### 应用内签名自动更新

从 **v1.1.0+** 起，Tine 正式启用签名应用内自动更新：

- **自动检测与交互横幅**：启动时按设置自动检查 GitHub Releases 更新，发现新版本后在顶部展示可交互更新横幅（支持查看/下载安装、跳过当前版本或关闭提示），也可随时在 `帮助 → 检查更新…` 或 `设置 → Updates` 中手动检测。
- **签名校验与升级方式**：内置官方 minisign 公钥，安装前自动校验对应 `.sig` 签名与 `latest.json` 清单；Windows NSIS 安装包采用 `passive` 平滑升级，Linux `.AppImage` 支持应用内更新。
- **安全一键重启**：安装完成后支持一键重启应用新版本；重启前会自动校验是否有进行中的 Git 写操作以及未保存的冲突编辑，并安全清理 Rebase / File History 会话。

## v1.1.0 新增特性

- **单行融合标题栏**：Windows 启用无原生标题栏（`set_decorations(false)`）+ 原生窗口阴影 + Win11 风格最小化/最大化/还原/关闭窗口控制按钮，与仓库标签栏合为单行；Linux 保留原生系统窗口装饰；标签拖拽排序与标题栏窗口拖拽、双击最大化严格隔离。
- **紧凑应用菜单栏与「关于 Tine」弹窗**：新增 4 个紧凑功能菜单（`文件` / `仓库` / `视图` / `帮助`），窗口宽度 `< lg` 时自动收折为 `☰` 按钮；直接复用 `CommandRegistry`，实时展示用户当前生效快捷键、命令可用状态及主题/语言勾选态，并支持完整键盘导航；新增 `关于 Tine` 弹窗（展示版本号、Git 环境、系统平台、许可证、仓库地址一键复制，以及直达「更新」与「诊断」面板的入口）。
- **提交图搜索框优化**：精简搜索框占位符，将快捷键提示独立为右侧 `<kbd>` 徽标，中英文界面下均零截断。
- **正式激活签名应用内自动更新**：内置官方 minisign 公钥并启用 Windows NSIS `passive` 升级模式，新增可交互启动更新横幅、`帮助 → 检查更新…` 直达自动检测，以及带后台写锁检查与未保存冲突保护的一键重启流程。

## 项目文档

- [技术方案与架构设计](docs/technical-proposal.md)
- [变更日志（CHANGELOG）](CHANGELOG.md)
- [维护者发布与签名指南](docs/release-guide.md)

## 开发路线图

- [x] **M0 原型与性能验证**：Workspace 与 Tauri 2 脚手架、`tine-git` 核心能力（Git 检测 / `open_repo` / `status v2` / `gix` 分页图遍历与增量 Lane 布局）、虚拟滚动提交图与状态界面、100k 提交仓库基准压测
- [x] **M1 日常可用**：暂存/提交、分支/远程/标签/Stash、Fetch/Pull/Push（含进度与取消）、Diff、文件监听、Command Log
- [x] **M2 核心体验对标**：行/块级暂存、交互式 Rebase、三方冲突合并、Cherry-pick / Revert、Blame 与 File History（[综合验收记录](docs/m2-acceptance.md)）
- [x] **M3 打磨与 1.0 发布**：多标签多仓库、每仓库代理、Submodule / Worktree / LFS、主题/快捷键/i18n、Git 与 Diff 偏好/日志诊断、自动更新与多平台安装包（**v1.0.0 已发布**）
  - [x] **M3 Part 1**：多仓库标签页、每仓库独立工作区、Active / Suspended / Closed 生命周期、repos.json 持久化与恢复、收藏分组、快速切换器、快捷键与后台挂起（[实现与验证记录](docs/m3-part1-workspaces.md)）
  - [x] **M3 Part 2**：每仓库 HTTP/HTTPS 代理配置（跟随/禁用/自定义）、`repos.json` 安全持久化、子进程级隔离注入、只读 `ls-remote` 连接测试、错误分类与全链路脱敏（[实现与验证记录](docs/m3-part2-proxy.md)）
  - [x] **M3 Part 3**：Git Submodule 子模块管理（组合状态、三方 Gitlink OID、Init/Update/Update to Remote/Sync/Add/Deinit/Remove、嵌套懒加载、独立标签打开、Local Changes 指针视图、每子模块代理隔离与父子无死锁写锁）（[实现与验证记录](docs/m3-part3-submodules.md)）
  - [x] **M3 Part 4**：Git Worktree 工作树管理（工作树枚举与身份模型、分支占用感知、4 模式创建、独立标签与代理隔离、Lock/Unlock/Move/Safe Remove/Prune、共享仓库写锁、`repos.json` 路径迁移与跨工作树协同刷新）（[实现与验证记录](docs/m3-part4-worktrees.md)）
  - [x] **M3 Part 5**：Git LFS 大文件管理（可选外部依赖检测与降级引导、纯 Rust 指针解析、本地安全初始化、`.gitattributes` 追踪规则与重规范化保护、1,000+ 文件虚拟化列表与详情、Fetch/Pull/Checkout/历史只读下载、每仓库代理隔离与 `sync_with_proxy` 修复、Local Changes / Diff / History / Conflict 集成）（[实现与验证记录](docs/m3-part5-lfs.md)）
  - [x] **M3 Part 6**：全局设置中心与主题系统（独立 `settings.json` 原子持久化与兼容保护、System / Light / Dark 三模式语义化主题、全应用与 CodeMirror 6 动态明暗适配、可配置 UI / 代码字体字号与虚拟列表/提交图自适应）（[实现与验证记录](docs/m3-part6-settings-theme.md)）
  - [x] **M3 Part 7**：自定义快捷键体系与命令面板（59 个强类型应用与 Git 命令注册表、跨平台快捷键解析与 8 层上下文优先级保护、可搜索 Command Palette 与快照过期校验、Keyboard Shortcuts 录制器与上下文感知冲突解决、外观与快捷键分区协同持久化、全仓动态快捷键提示与高频 Git 键盘导航）（[实现与验证记录](docs/m3-part7-shortcuts-command-palette.md)）
  - [x] **M3 Part 8**：双语国际化（零依赖编译期类型安全 EN / zh-CN 框架、5 大模块化命名空间共 2,493 个双语翻译键、全应用实时语言切换与 `Intl` 区域格式化、66 个命令体系与双语 CJK 优化 Command Palette）（[实现与验证记录](docs/m3-part8-i18n.md)）
  - [x] **M3 Part 9**：全局设置完善、Git 路径/身份、Diff 偏好与本地诊断（7 分区并发 `settings.json` 与全部 9 大设置分类、自定义 Git 路径探测与全局身份管理、Diff 上下文/忽略空白安全锁/折行、`tracing-appender` 7 日滚动日志与脱敏诊断包导出）（[实现与验证记录](docs/m3-part9-settings-diagnostics.md)）
  - [x] **M3 Part 10**：自动更新、多平台发布自动化与打包（`tauri-plugin-updater` 通道检查与下载进度、全平台 `tauri.conf.json` 打包元数据与 `icon.icns`、GitHub Actions Linux + Windows 预编译安装包发布矩阵与 `SHA256SUMS.txt`、版本同步与发行文档，签名自动更新已于 `v1.1.0` 正式激活）（[实现与验证记录](docs/m3-part10-release-v1.md)）
- [x] **v1.1.0 体验增强与签名自动更新**：Windows 单行融合标题栏（Linux 保留原生装饰）、4 个紧凑功能菜单（`文件` / `仓库` / `视图` / `帮助`）与 `关于 Tine` 弹窗、提交图搜索框优化，以及内置 minisign 公钥的签名应用内自动更新与一键重启（[变更日志](CHANGELOG.md)）

### M1 当前进度

- [x] 整文件暂存、取消暂存、丢弃、Commit / Amend、工作区及历史提交的统一与并排 Diff
- [x] 本地分支创建、切换、重命名和安全删除，从已有远程跟踪引用创建本地跟踪分支
- [x] 轻量与附注标签的创建、重命名和删除，远程仓库的添加、重命名、修改主 URL 和移除
- [x] Fetch / Pull / Push、进度显示与取消、Stash 保存与恢复
- [x] 活动仓库自动刷新、命令日志搜索、失败筛选和诊断复制

在侧边栏点分组右侧的 `+` 新建，悬停或用键盘聚焦条目可查看操作。创建分支或标签时默认使用历史视图中选中的提交，未选中时使用 HEAD。重命名附注标签会保留原标签对象、内部名称和签名。

添加远程后，点顶部 **Fetch** 更新远程分支。**Pull** 只允许快进，分叉时会停止。**Push** 推送当前分支到指定远程分支，可设置上游，不提供强制推送。请使用 SSH 或系统凭据助手。取消操作会终止本地任务，已经写入远端的提交不会回滚。

在 **Stashes** 旁点 `+` 保存改动，可选择包含未跟踪文件或保留暂存区。Apply 会保留记录，Pop 会在成功应用后移除记录，Drop 会直接删除选中的记录。

活动仓库自动监听文件和 Git 引用变化。文件监听受限时可按 F5 刷新。底部 **Command Log** 保留最近 500 条命令，可搜索命令、路径和错误摘要，或筛选失败项并复制命令和诊断信息。网络进度以流式方式显示，超长网络诊断只保留末尾部分。

### M3 Part 1 已完成功能

- 多仓库标签页：打开/关闭、中键关闭、指针拖拽排序、横向滚动、激活标签自动可见、右键菜单、完整路径提示、同名仓库父目录区分，以及未提交修改/冲突/Git 操作/后台任务状态标识。
- 每仓库独立工作区：提交图筛选、排序、选中提交与滚动锚点，Local Changes 文件选择与提交草稿，Diff 模式，File History/Blame 导航与选项，Sidebar 展开/滚动和面板尺寸均按仓库隔离；切换标签不再清空选择。
- 每仓库独立 Amend 安全校验：HEAD 或分支在后台变化时自动关闭 Amend，但保留提交草稿；行级选择、Discard 确认等与 Diff 快照绑定的状态不恢复。
- Active / Suspended / Closed 生命周期：单活文件监听、后台仓库取消只读查询并释放 Graph/History/Blame/Diff Session；后台 Git 写操作不中止；切回时主动补刷一次。
- `repos.json`：最近仓库、收藏与分组、标签顺序、激活仓库、轻量界面/导航状态和自动恢复开关；临时文件 + fsync + 原子替换、防抖串行写入、损坏备份与版本迁移。
- 快速切换器（`Ctrl/Cmd+K`）、标签快捷键、每仓库错误与后台结果隔离、批量关闭未保存冲突编辑的预检查，以及仓库管理器中的最近/收藏/分组维护。

详细架构、配置格式、快捷键、真实桌面与资源验证结果见 [M3 Part 1 文档](docs/m3-part1-workspaces.md)。

### M3 Part 2 已完成功能

- 每仓库独立 HTTP/HTTPS 代理模式：**Follow system / Git configuration**（默认）、**Disable proxy (direct connection)**、**Custom HTTP / HTTPS proxy**；仅对目标为 HTTP(S) 的 `fetch`/`pull`/`push`/`ls-remote` 子进程生效，兼容 Git 2.30，不影响 SSH / `git@` / `file://` / 本地仓库，不修改全局或仓库 `.git/config`，不禁用 TLS 校验。
- 复用 `repos.json` 的 `repoSettings.<canonicalPath>.proxy`：独立原子更新、保留未知扩展字段与未来版本保护、防止防抖旧快照覆盖、linked worktree 独立配置、关闭仓库保留与重启恢复。
- 子进程级覆盖与环境隔离：通过 `-c http.proxy=` + `-c remote.<name>.proxy=` 并移除子进程代理与 `NO_PROXY` 环境变量，可靠覆盖 `http.<url>.proxy`、`remote.<name>.proxy`、`GIT_CONFIG_*` 及 `NO_PROXY` 绕过问题。
- 网络设置对话框（顶部同步栏状态按钮及标签右键菜单入口）：实时 URL 校验、保存/取消（含未保存确认）/恢复默认、多 remote 选择、非 HTTP 范围提示、无 remote 空状态、基于只读 `git ls-remote` 的草稿连接测试（超时、主动取消、空仓库识别与 11 类错误分类）。
- 安全与脱敏：拒绝明文嵌入代理凭据（企业 NTLM 环境推荐使用无凭据本地转发代理），对命令日志、进度事件、错误详情、连接测试结果与 `Debug` 输出全面脱敏。

详细架构、优先级验证、企业/TFS/NTLM 示例、测试及 Xvfb 桌面实测结果见 [M3 Part 2 文档](docs/m3-part2-proxy.md)。

### M3 Part 3 已完成功能

- Sidebar **Submodules** 分区：一级非递归发现、组合状态标识（未初始化/正常/提交偏移/修改/未跟踪/冲突/缺失/无效配置/不可用）、名称与相对路径不一致/中文/空格/特殊字符支持、嵌套子模块按需懒加载展开、右键菜单、批量 Init & Update 与取消进度条。
- 详情与安全操作：区分父仓库 **HEAD Gitlink**、**Index Gitlink** 与子模块**实际 HEAD**；明确区分 **Init（仅注册配置）**、**Update to Recorded（Index）**、**Update to Remote（含 `branch = .` 与 `origin/HEAD`）**、**Sync URL（含脱敏差异预览）**、**Add（保持原生暂存、无自动提交、失败不盲删）**、**Deinit** 与 **Remove（保留 `.git/modules` 与无关 `.gitmodules` 修改）**；脏工作区、未跟踪、冲突、孤立分离提交、未推送本地提交与过期快照均受保护。
- **Local Changes** 集成与独立标签：展示 gitlink 摘要并支持暂存/取消暂存提交指针，禁止行/块级操作与普通 Discard；已初始化有效子模块可通过边界校验安全打开为独立仓库标签。
- 代理隔离与并发锁：复用 M3 Part 2 代理机制实现子模块独立覆盖/父仓库继承/失效阻止（穿透子模块 `clone`/`fetch` 子进程）；通过 `SubmoduleWriteLease` 稳定顺序锁定父仓库与已打开子模块标签并预订路径防止并发写入通道。

详细架构、数据模型、安全边界、代理验证、测试及 Xvfb 桌面实测结果见 [M3 Part 3 文档](docs/m3-part3-submodules.md)。

### M3 Part 4 已完成功能

- Sidebar **Worktrees** 分区与详情弹窗：从主仓库、bare 仓库或任意 linked worktree 正确发现整个工作树集合（优先 `--porcelain -z`，兼容 Git 2.30 回退 `--porcelain`），区分工作树根目录、独立 `git_dir` 与共享 `common_dir`，展示 Main/Linked/Current/Open/Detached/Unborn/Locked/Missing/Prunable/Dirty/Conflict 状态并支持受控并发探测（上限 4）。
- 创建与上下文集成：支持已有本地分支、从起点创建新分支（`--no-track`）、从远程跟踪分支创建本地跟踪分支与 Detached HEAD 四种模式（含实时预览、路径建议、取消与失败不盲删）；在 Branches 中标记其他工作树占用分支（`WT` 徽章、禁用 Switch/Delete 并提供跳转），在分支/远程分支/提交历史右键菜单与详情页提供创建工作树入口。
- 安全生命周期与 Prune：支持 **Lock / Unlock**（可选原因、`--reason=` 防注入）、**Move**（官方 `git worktree move` 与不覆盖冲突的 `repos.json` 路径迁移，妥善报告部分成功）、**Safe Remove**（无 `--force`，独立检测 ignored 文件、脏/未跟踪/冲突/进行中操作/孤立分离提交/已初始化子模块与打开标签，不删除关联分支）及 **Prune**（`--dry-run --verbose` 预览、默认到期策略与可选 `--expire now`、锁定保护与过期快照拒绝）。
- 并发安全与跨工作树刷新：通过 `WorktreeWriteLease`（共享 `common_dir` 锁 + 统一 `busy_paths` 预订，兼容 `SubmoduleWriteLease`）保护管理操作、共享分支引用变更与打开/关闭路径；`refreshRelatedWorktrees` 仅刷新当前活跃兄弟标签，挂起兄弟标签标记 `pendingRefresh` 而不唤醒后台重查询。

详细架构、身份模型、锁设计、测试及 Xvfb 解包 DEB 桌面实测结果见 [M3 Part 4 文档](docs/m3-part4-worktrees.md)。

### M3 Part 5 已完成功能

- 可选外部依赖与环境探测：探测系统 `git-lfs`（不内置二进制、不静默安装、不修改全局配置），解析版本/能力/过滤配置作用域（`local` / `worktree` / `global` / `system` / `mixed`）、`pre-push` Hook 状态、自定义 `lfs.storage` 与脱敏后的 LFS Endpoint；未安装 Git LFS 时常规 Git 操作与历史 LFS 指针读取保持可用，并提供 Windows / macOS / Linux 安装指引与重新检测入口。
- 本地安全初始化：仅支持确认后的仓库级 `git lfs install --local`（必要时 `--skip-repo`），严禁 `--force` 与全局修改；自动检测并保护已有自定义 Hook、外部共享 `core.hooksPath`、符号链接 Hook 与 bare/只读仓库，识别部分写入状态。
- 指针解析与追踪规则：抽取纯 Rust 规范 v1 指针解析器（LF/CRLF/扩展字段/异常拒绝/有界 4 KiB 探测），统一复用至历史查看、Diff 与冲突元信息；展示根 `.gitattributes`、子目录 `.gitattributes`、`.git/info/attributes` 与全局 attributes，限制自动编辑仅作用于根 `.gitattributes`（保护注释、无关属性、已暂存/未暂存编辑与哈希过期快照）；支持选中已跟踪文件的独立预览与 `git add --renormalize`（保护部分暂存与冲突）。
- 文件列表、传输与工作流集成：Sidebar **Git LFS** 分区与按需加载的 **LfsManagerDialog**（Overview / `@tanstack/react-virtual` 虚拟化 Files / Tracking Rules / Activity + 文件详情面板）；支持 **Fetch**（不改工作区、无默认 `--all`）、两阶段 **Pull**（下载后复检快照再检出，不执行 `git pull`）、仅检出本地缓存或下载并检出指定文件（拒绝会破坏语义的逗号路径、绝不恢复删除文件或覆盖修改文件）；与 Local Changes、Diff Viewer（元数据卡片与原始指针展开，禁用 LFS 行/块 patch）、HistoricalFileViewer（只读缓存下载）及 ConflictResolutionView 集成。
- 代理隔离、并发与脱敏：复用 M3 Part 2 代理机制覆盖 LFS Endpoint 与对象传输，修复 `cli::network::sync_with_proxy` 使 `git push`/`pull`/`fetch` 触发 `git-lfs` Hook 时同步注入 LFS URL 代理覆盖；通过 `LfsWriteLease`（`common_write_lock` → `lfs_storage_lock` → `repo write_lock`）与 `LfsTaskGuard` 协调并发、任务取消与 `process_wrap` 进程树回收，全面脱敏凭据、Header 与带签名查询参数。

详细架构、数据模型、CLI 映射、代理验证（含 loopback 旁路说明）、测试与 Xvfb DEB 实测结果见 [M3 Part 5 文档](docs/m3-part5-lfs.md)。

### M3 Part 6 已完成功能

- 应用级全局设置中心：主窗口顶部栏、`WelcomeScreen` 与快捷键（Windows/Linux `Ctrl+,`、macOS `Cmd+,`）统一进入；提供 `Appearance` 与 `Code & Diff` 分类（为后续快捷键、语言、Git、Diff、更新与诊断预留注册表扩展点），支持实时预览、键盘导航、`Escape` 关闭与焦点恢复、保存状态反馈（含失败重试/回退）以及仅重置外观设置的 **Reset Appearance Defaults**。
- 独立 `settings.json` 持久化（与 `repos.json` 隔离）：在 Tauri `app_config_dir()` 下采用临时文件 + `fsync` + 原子替换写入；支持首次无文件升级、字段类型与范围校验、顶层及嵌套未知扩展字段保留、损坏配置自动备份恢复、未来版本只读保护，以及单调序号并发防乱序覆盖。
- System / Light / Dark 三模式与语义化主题体系：基于 Tailwind CSS 4 `@theme inline` + CSS Variables 建立完整明暗语义 Token（含 WCAG AA 对比度与 8 色提交图双主题轨道色板），区分操作系统主题与窗口固定覆盖、同步 `color-scheme` 与原生窗口主题；完成全应用页面与弹窗迁移并通过颜色审计。
- CodeMirror 6 动态双主题与可配置排版：三方冲突编辑器与历史文件查看器通过 `Compartment` 就地重配置明暗主题与语法高亮，不丢失未保存内容、选区或撤销/重做历史；支持跨平台与 CJK 回退的 UI 字体/字号（11–18px）与代码字体/字号（10–24px），并动态联动全部虚拟列表行高与提交图 SVG 连线几何，切换外观不中断工作区与后台任务。

详细架构、`settings.json` 契约、颜色审计、自动化测试与 Xvfb DEB 桌面实测结果见 [M3 Part 6 文档](docs/m3-part6-settings-theme.md)。

### M3 Part 7 已完成功能

- **统一命令注册与 8 层上下文保护**：建立 59 个语言无关稳定 ID 的强类型命令体系（Application / Repository / Commit Graph / Local Changes / Diff / Conflict / Repository Management），单一应用级捕获阶段分发器统一管理键盘事件；严格保护 IME 组合输入、`AltGraph`、快捷键录制器、Settings 与模态确认框、命令面板、文本输入框、CodeMirror 与原生控件，消除后台穿透执行与重复写入风险，确保挂起仓库不保留可执行处理器。
- **可搜索 Command Palette（`Ctrl/Cmd+Shift+P`）**：主窗口顶栏与 WelcomeScreen 均提供直达入口；支持 6 级精准/前缀/词首/子串/模糊/关键词与绑定快捷键搜索、当前会话最近成功命令提升、不可用原因展示、打开前业务上下文快照与执行前过期校验（仓库切换、冲突路径或 Diff `patchId` 变化均拦截）以及不破坏 CodeMirror 选区与草稿的安全焦点恢复。
- **Keyboard Shortcuts 设置中心**：无缝接入 M3 Part 6 全局设置中心，支持命令/快捷键/上下文搜索与 All / Customized / Unbound / Conflicts 过滤；提供独立浮层快捷键录制器、上下文互斥感知冲突检测（如 Commit History 与 Conflict Editor 共用 `Ctrl/Cmd+F`，Staged 与 Unstaged 共用 `Space`）、原子替换解绑及单项/全部重置确认。
- **外观与快捷键分区协同持久化**：扩展 `settings.json` 的 `shortcuts.bindings`（区分默认、自定义与显式 `null` 解绑，保留旧扩展字段、未知命令 ID 与未来版本只读保护，与 `repos.json` 完全隔离）；后端共享单调 `last_client_seq`、前端采用分区单飞保存队列，保证字号滑块防抖与快捷键修改交叉保存互不覆盖且错误不被静默掩盖。
- **高频 Git 键盘工作流与动态提示**：补齐 Local Changes 文件列表（`↑/↓/Home/End/Enter` + `Space` 暂存/取消暂存）、Commit Message（`Ctrl/Cmd+Enter` 提交）、Commit Graph（`↑/↓/Home/End/PageUp/PageDown/Enter` + `Ctrl/Cmd+F` 搜索与防抖详情加载）、Diff 行级键盘选区与暂存/取消暂存选中行，以及 Conflict Editor 全套快捷键迁移；全应用 Tooltip、徽标与错误提示均实时反映用户当前绑定。

详细架构、完整命令与快捷键清单、冲突判定规则、自动化测试与 Xvfb DEB 桌面实测结果见 [M3 Part 7 文档](docs/m3-part7-shortcuts-command-palette.md)。

### M3 Part 8 已完成功能

- **零依赖类型安全双语框架（`src/i18n/**`）**：基于 React `useSyncExternalStore` 提供响应式语言切换、安全 `{param}` 插值、`document.documentElement.lang` 同步与 StrictMode 安全的系统语言变化监听（支持 `Follow System` / `English` / `简体中文`，自动将 `zh*` 区域映射为 `zh-CN`）。
- **5 大模块化词典（当前共 2,493 键 100% 对等）**：拆分 `common`（142）、`core`（439）、`git`（1,289）、`commands`（312）与 `settings`（311）共 **2,493** 个唯一键；编译期与自动化测试保证 100% 键名与 `{placeholder}` 占位符一致，全应用壳层、9 大设置面板与全部 10 个 Git 功能目录均完成迁移并支持实时语言切换。
- **双语 Command Palette 与 66 命令体系**：新增 7 个语言/设置/诊断/更新全局命令（总计 **66** 个强类型命令）；简体中文模式下所有命令同时保留中文关键词与英文别名，支持中/英/混合检索及 CJK 标题紧凑匹配优化排序，并集成 `Intl` 区域感知日期、相对时间、数字与字节格式化。

详细架构、词典分布、命令扩展与验证记录见 [M3 Part 8 文档](docs/m3-part8-i18n.md)。

### M3 Part 9 已完成功能

- **7 分区并发 `settings.json` 与 9 大设置分类**：在保留未知字段、损坏备份、未来版本只读保护与共享单调 `clientSeq` 的基础上，扩展 `language`、`general`、`git`、`diff`、`updates` 分区并与 `repos.json` 隔离；正式启用 `Appearance`、`Code & Diff`、`General`、`Keyboard Shortcuts`、`Language`、`Git`、`Diff`、`Updates`、`Diagnostics` 全部 9 个设置面板。
- **自定义 Git 路径与全局身份**：按 `custom_git_path > 多项可执行 PATH > Windows Git for Windows` 探测 `git >= 2.30`，提供只读 `validate_git_path`、欢迎页缺失/过旧/路径错误引导卡以及仅操作全局配置的 `user.name` / `user.email` 编辑器（绝不修改仓库 `.git/config`）。
- **Diff 偏好与安全保护**：支持自定义 Diff 上下文行数（`1–20`）、忽略空白（`-w`）与代码自动折行（`wordWrap`，动态虚拟列表行高测量），联动工作区与历史 Diff；启用忽略空白时前后端双重禁用行/块级暂存并展示明确警示；`confirmBeforeDiscard` 同步控制整文件与行/块级 Discard 确认。
- **每日滚动日志与脱敏诊断包**：接入 `tracing-appender` 在 `app_log_dir()` 落盘每日滚动日志（最多保留 7 个文件、零遥测），支持一键打开日志目录与原子导出脱敏 JSON 诊断包（自动清除凭据、Token 与 POSIX/Windows 主目录路径，拒绝符号链接与非普通文件，附带最近 100 条 Command Log 与 `<= 256 KiB` 日志尾）。

详细架构、Schema 契约、安全边界与测试记录见 [M3 Part 9 文档](docs/m3-part9-settings-diagnostics.md)。

### M3 Part 10 已完成功能（发布流水线与自动更新）

- **应用内自动更新**：集成 `tauri-plugin-updater` 与 `semver`，提供 `stable` / `prerelease` 通道过滤、版本跳过、`Channel` 流式下载进度与安装能力，并在无签名密钥的本地开发构建中安全降级（保证贡献者本地无密钥构建零障碍）；官方发布已于 `v1.1.0` 内置 minisign 公钥并正式激活签名自动更新、启动更新横幅与受保护一键重启。
- **多平台打包元数据与图标**：完善 `src-tauri/tauri.conf.json` 的发布者（`ghost0211`）、分类、许可证、Linux DEB/AppImage、Windows WebView2/NSIS（支持 English & SimpChinese，`passive` 升级模式）/WiX（固定 `upgradeCode`）与 macOS `minimumSystemVersion: "10.15"` / `hardenedRuntime`，补齐 `src-tauri/icons/icon.icns`。
- **GitHub Actions 发布流水线与发行文档**：新增 `.github/workflows/release.yml`，支持 Tag 推送与 `workflow_dispatch`（`prerelease` / `dry_run`），串联版本一致性与全量质量门禁（`verify`）、跨平台打包矩阵（当前 CI 发布 Linux `.deb`/`.AppImage` 与 Windows `.msi`/NSIS `.exe` 及签名 `.sig` / `latest.json`；macOS 预编译 `.dmg` 因 runner 拥堵暂未随 CI 发布，支持本地 `pnpm tauri build` 编译）及 `SHA256SUMS.txt` 发布（`publish`）；同步维护 `CHANGELOG.md` 与 [维护者发布指南](docs/release-guide.md)。

详细架构、流水线设计与验证记录见 [M3 Part 10 文档](docs/m3-part10-release-v1.md)。

### M2 已完成功能

- [x] 在统一和并排 Diff 中按行或按块暂存、取消暂存和丢弃改动
- [x] 交互式 Rebase：拖拽/键盘编排、六种操作、内置提交信息编辑、冲突与 Edit 暂停恢复
- [x] Rebase / Merge / Cherry-pick / Revert 仓库操作状态横幅与 Continue / Skip / Abort
- [x] 三方冲突合并编辑器：Ours / Base / Theirs 只读对照、CodeMirror 6 结果编辑、逐块解决、撤销重做与冲突块位置跟踪
- [x] 冲突保存与标记解决分离、过期快照保护、换行符/BOM 保留、二进制/修改删除/大文件/特殊文件降级处理
- [x] Rebase / Merge / Cherry-pick / Revert 的冲突解决与继续操作，以及 Stash 冲突处理
- [x] 单提交 Cherry-pick / Revert：提交历史右键菜单与提交详情入口、合并提交 Mainline Parent 选择、Cherry-pick `-x`、原生 Revert 消息、空结果提示与冲突闭环
- [x] File History：独立文件历史工作区、`git log --follow` 跨重命名/多次重命名/跨分页追踪、固定起始 Commit OID 的流式分页会话、历史起点切换与返回导航
- [x] 历史版本只读查看：只读 CodeMirror 6 历史文件内容、只读 Unified / Side-by-Side 历史文件 Diff、合并提交第一父提交比较与 Parent 选择、删除/重命名/二进制/大文件降级
- [x] Blame：虚拟化行级 Blame、相邻提交视觉分组与同提交高亮、提交 Popover 行操作、工作区 Blame 与未提交行、Ignore Whitespace / Moved / Copied 选项、Previous Revision 连续追溯与 Back trail

在 **Local Changes** 中打开文件，点击行号旁的复选框选择改动，按住 Shift 点击可跨块连续选择。并排视图里的删除行和新增行可以分别选中。切换视图会保留选区。使用 **Stage Selected** 暂存选中行，在暂存区使用 **Unstage Selected** 撤回。每个块的标题栏也提供整块操作。

**Discard** 只作用于工作区，需要确认。丢弃未跟踪文件的全部行会删除该文件。写入前会重新检查当前差异，内容已变化时需要重新选择。行和块操作仅适用于已完整加载的 UTF-8 普通文本差异，历史提交只读。

在 **Commit History** 中选中一个提交作为基准，点击 **Interactive Rebase...** 编辑该提交之后的提交计划。计划编辑器支持拖拽或 `Alt+↑/↓` 调整顺序，并可选择 `pick`、`reword`、`edit`、`squash`、`fixup`、`drop` 六种操作；执行前会校验非法计划、显示改写风险并要求确认。`reword`、`squash` 以及冲突后继续时由内置消息编辑器接管，不依赖系统 Vim/Notepad，也不会调用临时脚本。

Rebase 暂停在冲突或 `edit` 时，顶部状态横幅会显示进度与暂停原因，可打开 **Local Changes** 解决并暂存冲突后继续（Continue），或跳过当前提交（Skip）与中止（Abort）。Merge、Cherry-pick、Revert 也会显示对应横幅，并只提供 Git 实际支持的操作。应用重启后会从 Git 元数据恢复进行中的 Rebase 状态。

目前仅支持在工作区干净、已检出本地分支且所选范围不含合并提交时启动交互式 Rebase。取消初始计划不会改写历史。提交信息编辑超时会关闭编辑器，保留已暂存的冲突解决结果，可从横幅继续。**Skip** 和 **Abort** 均需再次确认，可能丢弃当前步骤的改动。

### Cherry-pick 与 Revert（M2 Part 4）

在 **Commit History** 中右键任意提交（即使它当前未被选中，也会作用于右键点击的提交），或选中提交后使用提交详情面板右上角的 **Cherry-pick... / Revert...** 按钮。确认弹窗会展示操作类型、来源提交的短 SHA 与完整 SHA（可复制）、标题、作者、提交时间、当前目标分支与 HEAD、变更文件数量及增删统计、操作影响说明和当前禁用原因。点击 **Cherry-pick / Revert** 前不会修改仓库。

- **Cherry-pick**：通过系统 Git 的 `git cherry-pick` 语义把所选提交应用到当前检出的本地分支，保留原作者与提交消息；可勾选 **Record source commit in message (-x)** 在消息中记录来源提交。来源分支、远程跟踪分支和 Tag 指向的历史提交均可选择。
- **Revert**：始终调用 `git revert --no-edit` 在当前分支创建反向提交并保留原有历史，使用 Git 原生生成的默认 Revert 消息，不会通过 reset 或手工反向 patch 模拟。
- **合并提交 Mainline Parent**：当所选提交有多个 parent 时，弹窗列出所有 parent 的序号、短 SHA、标题以及指向它们的本地分支 / 远程分支 / Tag 引用，并解释 Mainline Parent 的含义。必须明确选择 Parent 1..N 后才能执行，后端会以 `-m <n>` 传给 Git 并再次校验范围；普通提交与根提交不会要求选择。选择或切换父节点后，弹窗会重新计算相对于该父节点的变更。Revert 的增删统计按反向操作显示。Revert 合并提交时界面会提示可能影响后续再次合并该分支的行为。
- **前置条件**：仅支持工作区干净的本地分支，且仓库没有进行中的 Merge / Rebase / Cherry-pick / Revert、sequencer 操作或 Tine Rebase 编辑会话；Bare 仓库、尚无首个提交、Detached HEAD、暂存/未暂存修改、未追踪文件与未解决冲突都会在弹窗中显示具体阻止原因，执行时后端在获取每仓库写锁后重新校验。Tine 不会自动 stash、reset、clean 或 checkout 来绕过这些条件。预览后 HEAD、分支或工作区状态变化会拒绝执行并要求重新确认。
- **冲突与恢复**：发生冲突时不会作为普通红色错误处理，而是返回“已暂停”结果、更新仓库操作横幅并切换到 **Local Changes**，可直接打开三方冲突合并编辑器。支持多冲突文件、部分解决、保存但尚未标记解决、**Continue**（确认冲突全部解决后才可继续）、**Skip** 与 **Abort**（横幅中二次确认）。`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`MERGE_MSG`、`sequencer/` 均按仓库实际 Git 目录（含 linked worktree）读取，应用重启或外部终端发起/继续/中止后状态可恢复与刷新。
- **空结果与失败**：重复 Cherry-pick、空提交、已应用过的修改、Revert 空结果，以及冲突解决后结果与 HEAD 相同都会被识别为空结果并提示，不会自动创建空提交，也不会自动跳过。若 Git 保留了进行中状态（如 `CHERRY_PICK_HEAD`），横幅提供 **Skip / Abort** 而不提供无意义的 Continue；若 Git 没有留下状态（如部分 Git 版本的 Revert 空结果），不会显示虚假的操作横幅。普通命令失败仍以结构化错误与命令日志呈现，不会被误判为空结果。
- **当前限制**：本阶段仅支持单提交 Cherry-pick / Revert，暂不支持多提交批量、提交范围表达式、`--no-commit` 高级模式或自定义 Git 参数；消息使用 Git 默认语义与冲突后的 `MERGE_MSG`，不启动外部编辑器。操作成功后自动刷新提交历史、状态、Diff、提交详情与缓存；完成时自动选中新生成的提交并在提交图中定位。Revert 合并提交后的再次合并冲突仍需按 Git 语义手动解决。

### 三方冲突合并（M2 Part 3）

在 **Local Changes** 的 **Conflicts** 列表中点击文件名打开合并编辑器。顶部显示文件路径、冲突类型、当前 Git 操作来源、已解决/剩余冲突数和上/下一个冲突按钮；Ours 与 Theirs 以只读代码面板展示来源标题与说明，可切换显示 Base（stage 1）对照。Rebase 与普通 Merge 的 stage 2 / stage 3 含义不同：Rebase 中 Ours 是正在变基到的分支及已重放提交，Theirs 是当前正在重放的原始提交；界面会结合提交短 SHA、标题和操作进度明确标注，无法识别来源时直接显示 Git stage 2/3 说明。

下方 **Result** 使用 CodeMirror 6 编辑：支持行号、语法高亮（按文件类型懒加载）、搜索替换、选区、自动缩进、撤销/重做、关联滚动和调整面板尺寸。每个冲突块支持 **Accept Ours**、**Accept Theirs**、**Both（Ours → Theirs）**、**Both（Theirs → Ours）**、**Use Base**、**Mark Resolved**、**Reset Block** 和直接手动编辑；批量 **Accept All Ours / Theirs** 只替换冲突块并保留自动合并的非冲突内容，与整文件 **Use Ours / Use Theirs** 明确区分。手动编辑或已解决的块在批量覆盖前会二次确认。

**Save** 只写入工作区，保留 Git index 中的冲突阶段；**Save & Mark Resolved** 才通过 Git 暂存该文件并标记解决。若仍有未解决的冲突块或冲突标记，会要求明确确认；合法的代码字符串不会阻止保存。保存部分进度后重新打开会保留工作区已有的手动修改，剩余冲突块重复且无法唯一匹配等情况下会保留原文，提示手动编辑并可从 **Reset to Merge** 重新生成冲突块。文件被外部修改、在终端被暂存/解决或原 Git 操作已中止时，旧快照会被拒绝并提示复制当前结果或重新加载，不会静默覆盖。

二进制、非 UTF-8、超大文件以及自定义 filter / LFS / working-tree-encoding 等无法安全按文本写回的文件只提供整文件版本、保留工作区或删除等安全操作；符号链接与子模块提示使用外部工具或 Git CLI。修改/删除（UD/DU/AU/UA）与双方删除（DD）冲突清楚标记缺失版本，不显示无效的采纳按钮。

快捷键：`F7` 下一个冲突、`Shift+F7` 上一个冲突、`Ctrl/Cmd+S` 保存、`Ctrl/Cmd+F` 搜索、`Esc` 请求关闭（有未保存修改会确认）。切换仓库、关闭标签、切换视图或退出时会保护未保存的合并结果。**Stage All** 和 **Unstage All** 会跳过尚未解决的冲突文件。所有冲突清空后，若有进行中的 Git 操作，点击横幅中的 **Continue** 继续。Stash Apply / Pop 发生冲突时可直接从 **Conflicts** 列表处理，无需 Continue。

### File History、Blame 与历史版本（M2 Part 5）

- **File History 入口**：在 Commit History 选中提交 → 打开 Changed Files 文件操作按钮或右键菜单（`File History at This Commit` / `File History from HEAD` / `Blame This Version`）；在 Local Changes 的 Staged / Unstaged / Untracked 文件行右键；或在 Diff 查看器头部点击 History / Blame 图标。文件操作始终针对实际点击/选中的文件，未跟踪、新增未提交、删除等状态会明确显示可用性或禁用原因。
- **独立文件历史工作区**：保留应用顶部导航与仓库侧边栏，主区域以独立工作区打开并保留底层视图状态；**Back** 返回来源视图并恢复选中提交/文件（必要时滚动到原文件）与 Diff 模式。Show Commit 跳转到 Commit History 后，工具栏显示 **Return to File History**，可返回之前的历史/Blame 视图、选中位置与滚动位置；切换仓库或关闭仓库标签时会关闭并清理历史会话。
- **历史列表**：使用 TanStack Virtual 虚拟滚动。每项显示短 SHA、完整 SHA（可复制）、提交标题、作者、日期、变更类型、该历史提交中的真实路径、重命名前后的 `oldPath → newPath` 以及可低成本取得时的增删行数；支持单击或键盘 `↑/↓/Home/End` 选择、右键操作、无限滚动加载下一页（每页 50 条，最多 200 条）与加载更多按钮。选中提交后可查看 **Changes**（历史 Diff）、**File**（该版本完整文件）或 **Blame**（该版本行级追溯）。
- **历史起点与分页**：从 Commit Detail 打开默认基于选中的历史提交（保留该提交当时真实路径，即使文件现在已重命名或删除）；在历史头部或右键菜单可切换到 `History from HEAD`。从 Local Changes 打开固定基于当前 HEAD（打开时的 Commit OID），并明确提示工作区存在未提交修改。后端为每个会话启动一个持久 `git log --follow -M --raw --numstat -z` 流式子进程，起始 OID 固定，使用游标校验下一页请求；跨页测试覆盖重命名边界、无重复/遗漏，以及 HEAD 变化不会污染旧分页会话。
- **重命名追踪**：复用 Git 原生 `--follow` 与 `-M` 重命名检测，支持普通重命名、跨目录移动、连续多次重命名、重命名同时修改内容、中文/空格/方括号/前导短横线文件名以及 Unix 允许的换行文件名；历史条目保留所处版本的路径，旧路径内容、Diff 和 Blame 均按真实历史路径读取。删除文件的历史保留删除提交（D），File 标签提示文件在该提交不存在并提供查看父提交（删除前）版本入口；同一路径删除后重新创建会显示独立的 Added / Deleted 记录。
- **Historical File Content**：File 标签使用只读 CodeMirror 6 查看历史文件完整内容，支持复制原始内容（保留 CRLF 与无末尾换行语义）、懒加载语法高亮、**Blame This Version**；全程只读，不 checkout、不修改工作区/暂存区、不切换分支、不创建提交。二进制、非 UTF-8、符号链接、submodule gitlink、目录、Git LFS 指针与缺失文件都会明确说明；缺失时提供父提交版本入口。
- **Historical Diff**：Changes 标签只读复用现有虚拟化 Unified / Side-by-Side DiffViewer 与 DiffHunk/DiffLine 渲染，不显示 Stage / Unstage / Discard 操作。覆盖根提交、新增、删除、修改、重命名、二进制和大文件；合并提交默认与显式第一父提交比较，界面展示比较基准，并可选择其他 Parent，不会把多个父提交差异混合到同一个 Diff 中（同时修复了原有 `DiffTarget::CommitFile` 的合并提交/重命名比较）。
- **Blame 视图**：使用 `git blame --porcelain` 解析，虚拟化单列表渲染，元数据列（Author / Date / Commit / Line）在列表横向滚动时以 sticky 方式冻结，代码列使用等宽字体、默认不折行并支持横向滚动；保留 Tab、空格、缩进、空行、Unicode、CRLF 和无末尾换行。代码文本可选择/复制，长行不会撑破应用布局。
- **Blame 分组与行操作**：相邻同一提交连续行共享分组样式并减少作者/日期重复，保留提交短 SHA、左侧色条与低饱和分组底色，虚拟滚动进入分组中间仍可识别来源；悬停/选中会高亮同一提交的其他行。点击或右键代码行打开 Popover/菜单，显示完整 Commit SHA、提交标题、作者姓名/邮箱、提交时间、原始文件路径、原始行号与当前行号，并提供 **Copy Line**、**Copy Commit SHA**、**Show Commit**、**Show File History**、**Show Changes**、**Blame Previous Revision**。
- **Blame Previous Revision**：后端依据 porcelain 的 `previous`、`filename`、原始行号结合上一提交与当前提交文件的 Myers 行级差异映射位置；只有唯一映射时才标记精确行并定位高亮，行被新增或重写时打开上一版本并显示"可能为近似位置，请手动定位"的明确提示，不伪造精确行号。支持连续向前追溯多个版本，并通过工具栏 **Back** trail 返回之前的 Blame 目标、选中行和滚动位置；根提交、boundary 行、无 previous 记录或无行号映射时禁用并解释原因。
- **工作区 Blame**：在 Local Changes 右键已跟踪文本文件选择 **Blame**，直接对工作区版本运行 `git blame --porcelain`；未提交行显示为 `Uncommitted Changes`，不显示虚假作者、SHA 或时间，Git 全零 OID 不产生可跳转提交，工具栏显示未提交行数与 **View HEAD version** 切换；工作区文件已删除或在工作区重命名时会给出明确提示及 HEAD/删除前版本入口。未跟踪文件和未提交的新增文件显示明确禁用原因，不伪造历史。
- **Blame 选项**：支持 `-w` Ignore Whitespace（已实现）、`-M` Detect Moved Lines、`-C` Detect Copied Lines（默认关闭；移动到/复制检测成本较高，需用户主动启用）。选项变化会刷新 Blame 并按选项隔离缓存。
- **大文件与安全保护**：沿用 Diff 2 MiB / 20,000 行默认阈值，并额外保护单行超长文件（默认 50,000 字节/行）；硬上限 16 MiB / 200,000 行 / 1,000,000 字节/行，Blame 输出 64 MiB 有界读取，超出时返回明确说明而不是卡死或无限加载。历史内容与工作区读取均在内存/边界内保护，工作区读取拒绝符号链接及指向仓库外的父目录链接。Git 子进程统一通过 `GitCommandRunner` 执行（`LC_ALL=C`、`GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、Windows 无控制台窗口、独立 argv、`--` 与 `--literal-pathspecs`），历史/Blame 读取支持取消与超时。
- **性能验证**：仓库包含可复现的 benchmark：`cargo run --release -p tine-git --example bench_history`。该示例在独立临时仓库生成 1,000+ 单文件历史提交、4 次重命名、10,000 行文本和超过 2 MiB 的文件，并输出真实耗时。当前开发环境 Linux x86_64 release 一次运行结果：1,004 条历史（21 页/每页 50）首屏 2.07 ms、后续页平均 0.52 ms（最大 0.62 ms，全部后续页合计 10.37 ms）；10,000 行 Blame 10.33 ms；超大文件保护检查 0.11 ms / 0.06 ms。实际数字随机器与仓库变化，以本地运行为准。
- **已知限制**：Blame porcelain 为文本行协议，包含换行/回车字符的文件名会被明确拒绝；`git log --follow` 按 Git 原生启发式处理重命名，并默认可能省略部分合并提交，复制文件不会自动跨复制追踪；Previous Revision 对新增/重写行采用上一版本近似定位（带提示）而非精确行对应；Shallow Clone 的 boundary 行无法继续向前追溯；工作区 Blame 仅适用于已跟踪普通文本文件，Bare 仓库仅支持已提交版本只读操作；`-C` 全仓库复制检测可能较慢；本阶段不包含目录级历史、多文件历史聚合、在线 PR 集成或 IDE 编辑能力。

## 快速开始

```bash
# 安装前端依赖
pnpm install

# 启动 Tauri 桌面开发模式
pnpm tauri dev

# 从源码构建桌面安装包（Windows / Linux / macOS）
pnpm tauri build

# 运行 Rust 单元与集成测试
cargo test --workspace

# 运行 100k 提交仓库图遍历与 Lane 布局基准测试
cargo run --release -p tine-git --example bench_100k

# 运行文件历史 / Blame 性能基准测试（独立临时仓库）
cargo run --release -p tine-git --example bench_history

# 前端类型检查、单测与构建
pnpm typecheck && pnpm test && pnpm build
```

## 环境要求（开发）

- Git `>= 2.30`
- Git LFS（可选系统依赖，未安装时仍可使用普通 Git 功能；建议 `>= 2.0`，Windows 可通过 Git for Windows 或 `winget install GitHub.GitLFS`、macOS `brew install git-lfs`、Linux `sudo apt install git-lfs` / `dnf` / `pacman` 安装）
- Rust（stable）
- Node.js `>= 20` & `pnpm`
- Linux 开发需安装 Tauri 2 系统依赖（如 `webkit2gtk-4.1`）

## License

[MIT](LICENSE) © 2026 ghost0211
