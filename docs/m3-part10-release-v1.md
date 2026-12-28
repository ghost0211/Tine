# M3 Part 10：自动更新、多平台发布自动化与 v1.0.0 打包

本文档记录 Tine **M3 Part 10（自动更新体系、多平台打包元数据、GitHub Actions 发行流水线与 v1.0.0 正式发布准备）** 的架构实现、打包审计、CI 流水线设计、文档体系与验证结果。

---

## 1. 阶段范围与 v1.0.0 目标

1. **应用内自动更新基础架构**：集成 `tauri-plugin-updater 2.14.1` 与 `semver 1.0.28`，提供 `stable` / `prerelease` 通道过滤、版本跳过、下载流式进度与安装能力，并在未配置发布公钥时保持优雅 `unconfigured` 降级与无密钥本地打包可用。
2. **完整多平台打包元数据与图标**：补齐 `src-tauri/tauri.conf.json` 的发布者、分类、描述、许可证、Linux DEB/AppImage、Windows WebView2/NSIS/WiX 与 macOS 最小系统版本配置，并补全 `src-tauri/icons/icon.icns`。
3. **端到端多平台 GitHub Actions 发布流水线（`.github/workflows/release.yml`）**：覆盖版本一致性与全量质量校验、4 路并行多平台安装包构建、可选 Tauri Updater 签名与 `latest.json` 生成、`SHA256SUMS.txt` 校验和、隔离式 `dry_run` 草稿测试及自动化 Release 发布。
4. **v1.0.0 版本号同步与发行文档体系**：同步提升仓库版本至 `1.0.0`，建立标准 `CHANGELOG.md`、维护者发布指南 `docs/release-guide.md`，并更新 `README.md` 与 `docs/technical-proposal.md`。

---

## 2. 自动更新后端与设置界面

### 后端模块（`src-tauri/src/updater.rs` & `src-tauri/src/commands/updater.rs`）

- **依赖集成**：在 `Cargo.toml` / `src-tauri/Cargo.toml` 中接入 `tauri-plugin-updater 2.14.1` 与 `semver 1.0.28`，不依赖额外前端 npm 包，所有能力经由强类型 Rust IPC 暴露。
- **语义化版本与通道逻辑**：
  - `parse_semver`：兼容可选 `v`/`V` 前缀解析标准 SemVer。
  - `should_offer_update(current, candidate, channel)`：`stable` 通道自动忽略任何带预发布标识（如 `-rc.1`）的候选版本；`prerelease` 通道同时接受更新的稳定版与预发布版。
  - `is_version_skipped(candidate, skipped_version)`：结合 `settings.json` 中的 `updates.skippedVersion` 标记已跳过版本。
- **优雅降级与无密钥本地构建保障**：
  - `src-tauri/tauri.conf.json` 配置 `plugins.updater.endpoints` 指向 `https://github.com/ghost0211/Tine/releases/latest/download/latest.json`，并将 `pubkey` 默认留空、`bundle.createUpdaterArtifacts` 保持 `false`。
  - 当未嵌入 `pubkey` 时，`get_updater_config_status` 返回 `configured: false` 与明确的 `unconfiguredReason`，`check_for_updates` 优雅返回 `status: "unconfigured"` 而非崩溃；同时确保贡献者在本地无 `TAURI_SIGNING_PRIVATE_KEY` 环境下执行 `pnpm tauri build --bundles deb` 一次通过。
- **更新检查与安装的 5 个 IPC 命令**
  - `get_updater_config_status() -> UpdaterConfigStatus`
  - `check_for_updates({ channel?, automatic? }) -> UpdateCheckResult`（返回 `unconfigured | upToDate | available | error`）
  - `cancel_update({ checkId })` 使对应的手动检查结果失效。
  - `download_update({ selection, onProgress })` 推送下载进度，后端保留通过签名验证的安装包。
  - `install_update({ selection }) -> UpdateInstallResult` 复核检查 ID、版本和当前通道，取得所有打开仓库的写锁后才启动安装。
- 稳定通道读取默认更新端点。预发布通道从 GitHub 最近 100 条公开发行记录中筛选附带 `latest.json` 的版本标签，按 SemVer 选择最高版本，核对清单版本与标签。
- 桌面启动加载设置后延迟 4 秒检查。启用自动检查且已配置签名公钥时，每个通道在成功检查后的 24 小时内跳过重复检查。后台检查只提示可用版本，跳过的版本不提醒，也不会替换手动选择。
- 切换通道或关闭面板会使旧操作失效。下载前和安装前都会检查未保存的冲突编辑，等待工作区和偏好设置写入完成。

### 前端界面（`src/features/settings/UpdatesPanel.tsx`）

- 展示当前应用版本（`1.0.0`）、自动检查开关（`autoCheck`）、更新通道切换（`stable` / `prerelease`；切换通道时自动清空旧检查结果与错误状态，下载进行中除外）、已跳过版本管理（支持清除跳过）、手动 **Check for Updates** 与可用版本的发行说明展示、下载进度条及跳过/安装操作。
- 命令面板同步注册 `app.checkForUpdates` 命令直达更新面板。

---

## 3. 多平台打包元数据与图标（`src-tauri/tauri.conf.json`）

基于对 `tauri-utils 2.11.1` 配置 Schema 与 `src-tauri/icons/` 的审计，完成全平台发行元数据补齐：

- **应用元信息**：
  - `version`: `"1.0.0"`、`productName`: `"Tine"`、`identifier`: `"io.github.ghost0211.tine"`
  - `publisher`: `"ghost0211"`（修复未设置时 Tauri 从 identifier 第二段回退为 `"github"` 的问题）
  - `homepage`: `"https://github.com/ghost0211/Tine"`、`category`: `"DeveloperTool"`、`copyright`: `"Copyright © 2026 ghost0211"`、`license`: `"MIT"`、`licenseFile`: `"../LICENSE"`
  - 完整 `shortDescription` 与 `longDescription`
- **跨平台图标**：补齐 `src-tauri/icons/icon.icns`（macOS `.app`/`.dmg` Retina 图标），与既有 `32x32.png`、`128x128.png`、`128x128@2x.png`、`icon.ico`、`icon.png` 共同注册于 `bundle.icon`。
- **Linux**：`deb` 配置 `section: "devel"`、`priority: "optional"`、`recommends: ["git", "git-lfs"]`；`appimage` 配置 `bundleMediaFramework: false`（避免无必要的 GStreamer 体积膨胀）。
- **Windows**：`webviewInstallMode: { type: "downloadBootstrapper", silent: true }`、`allowDowngrades: true`；`nsis` 配置 `installMode: "currentUser"`、`languages: ["English", "SimpChinese"]`、`compression: "lzma"` 及安装/卸载图标；`wix` 固定 `upgradeCode: "e669d0a4-424b-506e-a6d3-58878cdbdd85"`（由 `pnpm tauri inspect wix-upgrade-code` 校验，防止升级产生重复安装项）与 `language: "en-US"`。
- **macOS**：`minimumSystemVersion: "10.15"`、`hardenedRuntime: true`（满足 Apple Notarization 前置要求）。

---

## 4. GitHub Actions 多平台发布流水线（`.github/workflows/release.yml`）

### 触发方式与权限

- **触发**：推送匹配 `v*` 的 Git Tag，或手动 `workflow_dispatch`（输入：`prerelease` 布尔默认 `false`、`dry_run` 布尔默认 `false`）。
- **权限与并发**：顶层最小权限 `contents: read`，仅发布相关作业声明 `contents: write`；并发组 `release-${{ github.repository }}` 设置 `cancel-in-progress: false` 避免发版中途被取消。

### 三阶段流水线

1. **`verify`（校验与草稿准备）**：
   - 严格校验 `Cargo.toml`（`[workspace.package]`）、`crates/tine-git/Cargo.toml`、`src-tauri/Cargo.toml`、`package.json`、`src-tauri/tauri.conf.json` 的 SemVer 一致性，并在 Tag 推送时校验与 Git Tag 完全一致。
   - 运行完整质量门禁：`pnpm typecheck`、`pnpm test`、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings` 与 `cargo test --workspace`（`TINE_REQUIRE_GIT_LFS: "1"`，与 `ci.yml` 完全对齐）。
   - 手动发布和标签推送都要核对已有远端标签指向的提交，包括附注标签。未创建标签时，正式发布会将目标固定到本次构建的提交。
   - 单点创建或复用草稿 GitHub Release（避免 4 路并行构建矩阵竞态）：
     - `dry_run == true`：始终创建隔离草稿 `vX.Y.Z-dry-run-<run_number>`，绝不干扰真实 `vX.Y.Z` 草稿或已发布版本；
     - 正式发版：分页查询现有 Release（`gh api --paginate --slurp`），拒绝覆盖已发布版本；若复用同一 Tag 的失败草稿，先分页删除全部残留旧资产（包括旧 `latest.json` 与 `.sig`）再启动构建。
2. **`build`（4 路并行跨平台矩阵，`fail-fast: false`）**：
   - `ubuntu-22.04`（`x86_64-unknown-linux-gnu`）：安装 `libwebkit2gtk-4.1-dev`、`libappindicator3-dev`、`librsvg2-dev`、`patchelf`、`git-lfs`，构建 `.deb` 与 `.AppImage`。
   - `windows-latest`（`x86_64-pc-windows-msvc`）：构建 `.msi` 与 NSIS `.exe`。
   - `macos-latest`（`aarch64-apple-darwin` & `x86_64-apple-darwin`）：分别并行构建 Apple Silicon 与 Intel `.app` / `.dmg` 及更新归档。
   - 各平台通过 `tauri-apps/tauri-action@v1` 上传安装包，设置 `uploadUpdaterJson: false`。启用签名时必须配置公钥，并同时上传更新包和签名文件。
3. **`publish`（校验和、发行说明与发布）**：
   - 按平台和安装包格式核对四组工作流产物与草稿资产的 SHA-256，缺失、内容不符或签名文件不匹配时终止发布。生成 `SHA256SUMS.txt`，发布前复查标签和资产列表。
   - 从 `CHANGELOG.md` 提取 `[<version>]` 段落作为发行说明（未命中时生成干净回退文案，且 `dry_run` 链接指向 `GITHUB_SHA` 避免 404）；启用签名时统一生成 `latest.json`，写入各平台下载地址、签名和发行说明。
   - 幂等上传 `SHA256SUMS.txt`，随后根据 `dry_run` 决定发布 Release（`draft: false`）或保持草稿（`draft: true`），并在 `$GITHUB_STEP_SUMMARY` 输出完整发布摘要与校验和表。

---

## 5. v1.0.0 版本号同步与发行文档

- **版本同步至 `1.0.0`**：已统一更新 `Cargo.toml`、`Cargo.lock`（仅更新 workspace 成员 `tine` / `tine-git`，外部依赖零漂移）、`package.json` 与 `src-tauri/tauri.conf.json`，并通过 `.github/workflows/release.yml` 版本校验脚本（`v1.0.0`）验证。
- **核心发行文档**：
  - `CHANGELOG.md`：采用 Keep a Changelog 1.1.0 与 SemVer 2.0.0 规范，完整记录 `1.0.0`（M0、M1、M2 及 M3 Parts 1–10 全部特性）。
  - `docs/release-guide.md`：面向维护者的实操手册，涵盖版本升级清单、`pnpm tauri signer generate -w ~/.tauri/tine.key` 密钥生成、GitHub Secrets、`tauri.conf.json` 公钥与端点配置、`dry_run` 与 Tag 发版步骤、Linux/macOS/Windows `SHA256SUMS.txt` 校验命令，以及 macOS 公证与 Windows Authenticode 签名指引。
  - `README.md` 与 `docs/technical-proposal.md`：同步标记 M3 里程碑与 `v1.0.0` 交付完成。

---

## 6. 自动化质量门禁结果

| 检查项 | 结果 |
| --- | --- |
| `pnpm typecheck` (`tsc --noEmit`) | **PASS（0 errors）** |
| `pnpm test` (`vitest run`) | **35/35 文件，243/243 测试通过** |
| `pnpm build` (`tsc --noEmit && vite build`) | **PASS** |
| `cargo fmt --all -- --check` | **PASS** |
| `cargo clippy --workspace --all-targets -- -D warnings` | **PASS（0 warnings）** |
| `cargo test --workspace` | **337/337 测试通过**（`tine_lib` 62 + `tine-git` 275） |
| 全仓自动化测试合计 | **580/580 测试通过** |
| `git diff --check` | **PASS（clean）** |
| `.github/workflows/release.yml` 校验 | PyYAML 语法校验、全部 6 段内嵌脚本 `node --check`、版本对齐校验（`v1.0.0`）及 mock `gh`/`curl` 端到端测试（dry-run 隔离、旧资产删除与 204 处理、已发布保护、`latest.json` `notes` 回填）均 **PASS** |

---

## 7. 真实 `Tine_1.0.0_amd64.deb` 构建、Xvfb 桌面验证与资源观测

### 7.1 真实发布包构建与元数据审计

在未设置 `TAURI_SIGNING_PRIVATE_KEY` 条件下运行 `pnpm tauri build --bundles deb` 一次成功：

- **产物路径**：`target/release/bundle/deb/Tine_1.0.0_amd64.deb`
- **包体大小**：**11.75 MiB**（`12,320,846` 字节），`Installed-Size: 39450` KiB
- **`dpkg-deb -I` 元数据核验**：
  - `Package: tine`、`Version: 1.0.0`、`Architecture: amd64`
  - `Maintainer: ghost0211`（确认 `bundle.publisher` 生效，不再回退为 `github`）
  - `Section: devel`、`Priority: optional`
  - `Depends: libwebkit2gtk-4.1-0, libgtk-3-0`
  - `Recommends: git, git-lfs`

### 7.2 真实 Xvfb 桌面端到端验证（`1360×860`，隔离 `HOME` / `XDG_*`）

解包 `Tine_1.0.0_amd64.deb` 至 `/tmp` 并在 `xvfb-run` + `dbus-run-session`（软件渲染 `WEBKIT_DISABLE_DMABUF_RENDERER=1`、`LIBGL_ALWAYS_SOFTWARE=1`）下全流程验证：

- **场景 A（双语切换与重启持久化）**：PASS — WelcomeScreen、9 分类设置中心、Sidebar、Commit Graph、Local Changes 与 Diff 实现 EN ↔ 简体中文即时切换，`settings.json` 持久化 `language.locale: "zh-CN"`，重启后直接以简体中文启动。
- **场景 B（双语 Command Palette）**：PASS — 简体中文模式下中英文检索（`设置`/`诊断`/`更新` 与 `settings`/`language`/`diagnostics`）均精准排序命中并直接执行。
- **场景 C（Git、Diff 与 General 设置）**：PASS — 验证 `git 2.43.0`（`系统 PATH`）、无效/有效路径只读校验、隔离 `$HOME/.gitconfig` 写入不污染仓库 `.git/config`、`contextLines: 5` + `ignoreWhitespace` 只读警告条 + `wordWrap`（首测暴露的虚拟行重叠经 `remeasureDiffVirtualRows` 修复并重建 DEB 复测通过，Unified/Split/实时切换均零重叠）以及 `confirmBeforeDiscard` / `restoreWorkspace` 持久化。
- **场景 D（本地滚动日志与诊断）**：PASS — `Diagnostics` 面板正确显示 `v1.0.0`、`linux / x86_64`、Git 与 LFS 状态，磁盘 `tine.2026-12-27.log` 正常跨会话落盘（`177 B -> 354 B`）。
- **场景 E（Updates 面板与明暗主题）**：PASS — `Updates` 面板显示 `当前版本: v1.0.0`、通道切换（`稳定版` ↔ `预发布版`）正常，点击 `检查更新` 优雅呈现未配置公钥提示无崩溃；简体中文下 Light 与 Dark 主题渲染与重启恢复均正常。

### 7.3 场景 F：运行时资源观测

| 观测阶段 | 主进程 `tine`（RSS / 线程） | 全进程树（`tine` + `WebKitWebProcess` + `WebKitNetworkProcess`） | 残留 `git` 子进程 / 运行时异常 |
| --- | --- | --- | --- |
| 空闲 WelcomeScreen | **153.9 MiB / 23 threads** | **390.2 MiB / 46 threads** | `0` 残留 / `0` panic |
| 活动仓库 + Diff + Settings 稳态（Session 2） | **166.6 MiB / 26 threads** | **474.9 MiB / 59 threads**（WebProcess 259.5 MiB / 22 threads；NetworkProcess 48.8 MiB / 11 threads） | `0` 残留（运行中与退出后）/ `0` panic 或致命错误 |

## 8. 交付审核后的回归验证

本节记录修复后的复测结果。第 6、7 节保留首次交付时的测试数据。

| 检查项 | 复测结果 |
| --- | --- |
| 前端与 Rust | 36 个前端测试文件共 245 项通过，启用 Git LFS 的 Rust 工作区测试 341 项通过。类型检查、格式检查和 Clippy 通过。 |
| 发布脚本 | `node --test .github/scripts/check-release.cjs` 的 4 项测试通过。6 段工作流脚本通过语法检查。用模拟资产运行发布阶段，覆盖有无签名文件的草稿与正式发布路径，并确认校验后替换资产会阻止发布。 |
| Linux DEB | 在隔离的 Xvfb 桌面复测。外部修改使旧丢弃确认和忽略空白模式下的旧暂存命令失效，刷新后可正常暂存。保存全局用户名时保留外部更新的邮箱和仓库本地配置。诊断导出未包含测试身份明文。 |
| 待发布环境验证 | 当前构建未嵌入更新公钥，已验证未配置提示和通道保存。真实签名升级、GitHub Actions 发布矩阵和其他平台安装仍需在发布环境验证。 |
