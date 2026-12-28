# M3 Part 9：全局设置完善、Git 路径与身份、Diff 偏好与本地诊断

本文档记录 Tine **M3 Part 9（全局设置中心补齐、Git 可执行文件路径与全局身份、Diff 偏好与安全保护、本地滚动日志与脱敏诊断包）** 的架构设计、配置契约、IPC 接口、安全边界与自动化验证结果。

---

## 1. 阶段范围与非目标

### 本阶段交付范围

1. **统一 `settings.json` 7 分区并发持久化架构**：保持 `APP_SETTINGS_VERSION = 1` 与 `repos.json` 完全解耦，扩展 `language`、`general`、`git`、`diff`、`updates` 5 个配置分区（与既有 `appearance`、`shortcuts` 组成 7 分区），全部保留未知字段、支持原子写入与共享单调 `clientSeq` 并发防乱序。
2. **9 大分类全局设置中心全部就绪**：启用 `Appearance`、`Code & Diff`、`General`、`Keyboard Shortcuts`、`Language`、`Git`、`Diff`、`Updates`、`Diagnostics` 全部 9 个设置面板及独立分区重置操作。
3. **自定义 Git 路径发现与全局 Git 身份管理**：按 `custom_git_path > 系统 PATH（遍历可执行项）> Windows Git for Windows 默认路径` 探测 `git >= 2.30`，支持实时只读校验、生效应用与欢迎页缺失/过旧引导；支持读写全局 `user.name` / `user.email`（不触碰仓库 `.git/config`）。
4. **Diff 偏好设置与空白忽略暂存安全锁**：支持配置 Diff 上下文行数（`1..=20`）、忽略空白（`-w`）与自动折行（`wordWrap`），联动工作区 Diff、历史 Diff 与行/块级暂存；启用忽略空白时前后端双重禁用行/块级暂存以防生成错误补丁。
5. **通用工作区安全设置**：在 `General` 面板集成 `restoreWorkspace`（来自 `repos.json`）与 `confirmBeforeDiscard`（来自 `settings.json`），精确控制整文件与行/块级 Discard 确认行为。
6. **本地每日滚动日志与脱敏诊断包**：基于 `tracing-appender 0.2.6` 在 `app_log_dir()` 输出磁盘本地每日滚动日志（最多保留 7 个文件、零遥测），提供打开日志目录与原子导出脱敏 JSON 诊断包能力。

### 明确非目标

- 任何形式的遥测、崩溃自动上报或后台匿名统计
- 修改仓库级 `.git/config` 中的 `user.name` / `user.email` 或自动安装系统 Git
- 内嵌完整 Git 二进制发行版或外部第三方 Diff/Merge 工具进程编排

---

## 2. 统一 `settings.json` 7 分区 Schema 与并发保存

### 完整配置结构（Version 1）

```json
{
  "version": 1,
  "appearance": {
    "theme": "system",
    "uiFontFamily": "system",
    "uiFontSize": 13,
    "codeFontFamily": "default",
    "codeFontSize": 12
  },
  "shortcuts": {
    "bindings": {}
  },
  "language": {
    "locale": "system"
  },
  "general": {
    "confirmBeforeDiscard": true
  },
  "git": {
    "customGitPath": null
  },
  "diff": {
    "contextLines": 3,
    "ignoreWhitespace": false,
    "wordWrap": false
  },
  "updates": {
    "autoCheck": true,
    "channel": "stable",
    "skippedVersion": null
  }
}
```

### 字段校验与约束

| 分区与字段 | 默认值 | 校验规则 |
| --- | --- | --- |
| `language.locale` | `"system"` | 枚举 `"system"` \| `"en"` \| `"zh-CN"` |
| `general.confirmBeforeDiscard` | `true` | 布尔值；关闭时跳过常规 Discard 二次确认，仍保留繁忙/冲突/子模块安全锁 |
| `git.customGitPath` | `null` | 非空裁剪字符串或 `null`；拒绝控制字符与 NUL 字节，最大长度 1,024 字符 |
| `diff.contextLines` | `3` | 整数 `1..=20` |
| `diff.ignoreWhitespace` | `false` | 布尔值；为 `true` 时后端向 `git diff` 传递 `-w` 并强制禁用行/块级暂存 |
| `diff.wordWrap` | `false` | 布尔值；前端控制 Unified / Side-by-Side 折行与动态行高测量 |
| `updates.autoCheck` | `true` | 布尔值 |
| `updates.channel` | `"stable"` | 枚举 `"stable"` \| `"prerelease"` |
| `updates.skippedVersion` | `null` | 非空裁剪字符串或 `null`（有效 semver） |

### 并发协调与安全保障

- **Rust 端（`src-tauri/src/settings.rs` & `src-tauri/src/commands/settings.rs`）**：顶层与全部 7 个分区均携带 `#[serde(flatten)] extra` 保留未知字段；共用 `atomic_write`（临时文件 + `sync_all` + 原子替换）、损坏配置自动备份（`settings.json.corrupt-*`）、未来版本只读保护（`canSave = false`）及单调 `last_client_seq` 防乱序覆盖。新增 10 个类型安全 IPC 命令：
  - `update_language_settings` / `reset_language_settings`
  - `update_general_settings` / `reset_general_settings`
  - `update_git_settings` / `reset_git_settings`（保存或重置后实时刷新 `AppState` 的 Git 探测配置）
  - `update_diff_settings` / `reset_diff_settings`
  - `update_updates_settings` / `reset_updates_settings`
- **前端（`src/stores/settingsStore.ts` & `src/lib/settingsModel.ts`）**：将 M3 Part 7 的双分区队列推广为 **7 分区单飞保存队列**（共享递增 `dispatchSeq`），任意两个分类同时修改（如调整 Diff 上下文滑块与修改语言或快捷键）互不覆盖且错误状态独立隔离。

---

## 3. 全局设置中心 9 大分类总览

`src/features/settings/settingsRegistry.ts` 与 `SettingsDialog.tsx` 正式激活全部 9 个分类（全量语义化主题 Token，零硬编码调色板颜色与 `#hex`）：

| 顺序 | 分类 ID | 面板组件 | 主要配置与能力 |
| ---: | --- | --- | --- |
| 1 | `appearance` | `AppearancePanel.tsx` | System / Light / Dark 主题、UI 字体与字号 |
| 2 | `code` | `CodeDiffPanel.tsx` | 等宽代码字体、代码字号与代码预览 |
| 3 | `general` | `GeneralPanel.tsx` | 启动恢复工作区（`repos.json`）、Discard 确认开关（`settings.json`） |
| 4 | `shortcuts` | `KeyboardShortcutsPanel.tsx` | 66 个命令快捷键搜索、录制、冲突解决与重置 |
| 5 | `language` | `LanguagePanel.tsx` | 跟随系统 / English / 简体中文切换与实时区域格式预览 |
| 6 | `git` | `GitPanel.tsx` | 当前 Git 版本与来源、自定义路径选择/校验/保存、全局 `user.name` / `user.email` |
| 7 | `diff` | `DiffPanel.tsx` | 上下文行数（1–20）、忽略空白（`-w`）及安全提示、代码折行开关 |
| 8 | `updates` | `UpdatesPanel.tsx` | 当前版本、更新通道、自动检查、手动检查与下载进度安装 |
| 9 | `diagnostics` | `DiagnosticsPanel.tsx` | 运行环境摘要复制、每日滚动日志列表、打开日志目录、导出脱敏诊断包 |

---

## 4. 自定义 Git 路径发现、验证与全局身份

### 路径发现优先级与多 `PATH` 候选过滤

- **`crates/tine-git/src/cli/mod.rs`**：按 `custom_git_path > 系统 PATH > Windows Git for Windows 常见安装路径` 依次解析，校验 `git >= 2.30`。
- 新增 `collect_git_in_path_env`：按 `PATH` 声明顺序枚举所有可执行候选（Unix 校验可执行权限位 `0o111`），当靠前的 `PATH` 目录存在过旧版本 Git 时可自动回退到后续满足 `>= 2.30` 的可执行文件。
- 向后兼容扩展 `GitEnvironment`：`source`（`"custom" | "path" | "windowsDefault"`）、`customPath: Option<String>`、`customPathError: Option<String>`。
- **启动与热更新**：`AppState` 启动时自动读取 `settings.git.customGitPath`；`GitPanel` 支持原生文件选择器（`pickFile`）、只读 `validate_git_path`（不修改持久化设置，区分有效/版本过旧/不可执行错误）以及保存/恢复自动检测（保存失败时阻断成功提示与错误缓存失效）。
- **欢迎页引导（`WelcomeScreen.tsx` & `App.tsx`）**：当未检测到 Git、版本低于 `2.30` 或自定义路径无效时，欢迎页展示结构化引导卡片（`data-testid="welcome-git-guidance"`），直接提供 **Configure Git Path…** 与 **Re-detect Git**；主窗口顶部 Git 警告横幅在无活动仓库时自动收敛以避免重复显示。

### 全局 Git 身份管理（`crates/tine-git/src/cli/identity.rs`）

- `get_global_git_identity()`：通过受控 `GitCommandRunner` 执行 `git config --global --null --get` 读取全局 `user.name` 与 `user.email`（未配置键返回 `None`）。
- `set_global_git_identity(expected, name, email)` 只写入相对表单初始值发生变化的字段。若同一字段在外部已更改，保存会中止并重新读取配置。拒绝控制字符，清空字段会执行 `--global --unset-all`，仓库本地配置保持原样。命令日志隐藏身份值，诊断导出也会遮蔽旧记录中的身份命令和错误输出。

---

## 5. Diff 偏好与安全边界

- **后端支持（`crates/tine-git/src/cli/diff.rs`、`src/patch.rs`、`src/history/diff.rs`、`src-tauri/src/commands/{mod,history}.rs`）**：
  - `get_file_diff` 与 `get_historical_file_diff` 新增可选参数 `contextLines`（钳制 `1..=20`，默认 `3`）与 `ignoreWhitespace`（默认 `false`，启用时传入 `-w`），完全兼容旧调用方。
  - `FileDiff` 新增 `ignoreWhitespace: bool`；当 `ignoreWhitespace == true` 时后端强制置 `patchId = None`。整文件暂存与取消暂存命令另用未过滤的 `wholeFilePatchId` 校验。快照不可用时，命令面板会提示改用文件列表。
  - `apply_selection` 显式拒绝 `ignoreWhitespace == true` 的任何 patch 写请求，并接受 `contextLines` 使自定义上下文（1–20 行）下的行/块级暂存与 `patchId` 快照校验保持 100% 一致；`stage_files` / `unstage_files` 同步接受 `contextLines` 以匹配 Command Palette 的 `expectedPatchId` 校验。
- **前端集成（`DiffViewer.tsx`、`usePatchControls.tsx`、`ChangesPanel.tsx`、`HistoryChangesPane.tsx`）**：
  - 将 `contextLines` 与 `ignoreWhitespace` 纳入工作区与历史 Diff 的 TanStack Query Key，修改设置即刻刷新视图。
  - 启用 `ignoreWhitespace` 时在工作区 Diff 顶部显示醒目的本地化安全提示条，并禁用所有行/块级 Stage、Unstage 与 Discard 操作。
  - 启用 `wordWrap` 时在 Unified 与 Side-by-Side 视图动态启用 `@tanstack/react-virtual` `measureElement`、`ResizeObserver`（按 `clientWidth` 变化触发）以及 `remeasureDiffVirtualRows`（在 `virtualizer.measure()` 清空缓存后立即重测已挂载 `[data-index]` 节点的真实 `offsetHeight`），确保多行折行零重叠；关闭时仅调用 `virtualizer.measure()` 恢复固定行高并保持零额外测量开销。
  - 整文件丢弃前，`prepare_discard` 记录指定路径的分支、索引状态与文件内容摘要。确认后在仓库写锁内重新核对，发生变化时保留文件并提示复查。
  - `confirmBeforeDiscard` 同步接入 `ChangesPanel.tsx`（整文件丢弃）与 `usePatchControls.tsx`（行/块级丢弃），关闭确认后仍完整保留繁忙锁、冲突文件、子模块 gitlink 与快照一致性保护。

---

## 6. 本地每日滚动日志与脱敏诊断包

### 每日滚动日志（`src-tauri/src/logging.rs`）

- 引入 `tracing-appender 0.2.6`（`Rotation::DAILY`、`LOG_FILE_PREFIX = "tine"`、`LOG_FILE_SUFFIX = "log"`、`MAX_DAILY_LOG_FILES = 7`），写入 Tauri 标准 `app_log_dir()`（纯本地磁盘落盘，零网络遥测）。
- 初始化前执行目录写权限探针；成功创建 `RollingFileAppender` 后执行旧日志清理以确保磁盘文件总数严格不超过 7 份；若日志目录不可用或只读则优雅降级为仅 `stderr` 输出，绝不阻塞应用启动。

### 诊断信息与脱敏导出（`src-tauri/src/diagnostics.rs` & `src-tauri/src/commands/diagnostics.rs`）

- 权限扩展：`src-tauri/capabilities/default.json` 最小化新增 `"dialog:allow-save"` 供用户选择诊断包保存位置。
- 新增 3 个 IPC 命令：
  - `get_diagnostics_info()`：返回应用版本、OS/架构、Git 环境信息、可选 Git LFS 探测状态（缺失不报错）、配置目录、日志目录、文件日志激活状态、滚动日志文件列表（文件名、大小、修改时间）、打开仓库数与 Command Log 计数。
  - `open_log_directory()`：若日志目录不存在则先创建，随后复用 `reveal_repo_path` 的安全系统打开器逻辑在文件管理器中展示。
  - `export_diagnostic_bundle(destination_path)`：以 `DIAGNOSTIC_BUNDLE_SCHEMA_VERSION = 1` 原子写入脱敏 JSON 诊断报告：
    - 目标路径严格拒绝符号链接、目录及任何非普通文件（`!meta.file_type().is_file()`）；
    - 复用代理/命令脱敏器，全面清除 URL userinfo、凭据、Token、签名查询参数，以及 POSIX 与 Windows（反斜杠与正斜杠归一化）用户主目录路径；
    - 仅导出脱敏后的 `settings.json` 与 `repos.json` 计数/模式摘要（绝不含提交草稿、冲突编辑内容、仓库文件内容或明文路径凭据）、最近最多 `100` 条脱敏 Command Log 与最新日志文件尾部（上限 `256 KiB` 并标记是否截断）。

---

## 7. 自动化测试验证

- `cargo fmt --all -- --check`：**PASS**
- `cargo clippy --workspace --all-targets -- -D warnings`：**PASS（0 warnings）**
- `cargo test --workspace`：**337/337 测试通过**（`tine_lib` 62 项 + `tine-git` 275 项，覆盖 7 分区 `settings.json` 校验与并发序、多 `PATH` Git 探测、全局身份读写与注入拒绝、自定义上下文与忽略空白只读拒绝、7 日滚动日志裁剪、POSIX/Windows 路径脱敏与非普通文件导出拦截）
- `pnpm typecheck && pnpm test && pnpm build`：**35/35 测试文件，243/243 测试通过**（含 `diffRows.test.ts` 新增 2 项 `remeasureDiffVirtualRows` 折行无重叠回归测试），全仓合计 **580 项自动化测试全部通过**

---

## 8. Linux 真实 Tauri 桌面验证

在 Linux x86_64 环境下解包真实 `Tine_1.0.0_amd64.deb`，使用完全隔离的 `HOME` / `XDG_*` 目录与独立临时 Git 仓库，在 `xvfb-run`（`1360×860`）+ `dbus-run-session` 下完成验证：

- **E2E 实测发现并闭环修复真实视觉缺陷**：首次 Xvfb 实测开启 `Diff -> wordWrap` 后，发现 `@tanstack/virtual-core` 的 `virtualizer.measure()` 会清空 `itemSizeCache` 而不重测已挂载节点，导致超长折行与下一行 Diff 重叠。随后在 `DiffViewer.tsx` 中新增 `remeasureDiffVirtualRows`（于 `useLayoutEffect` 与宽度变化 `ResizeObserver` 中即时重测可见 `[data-index]` 元素）并补充 2 项单测；重新构建 `Tine_1.0.0_amd64.deb` 复测后，Unified、Split 及实时开关切换模式下均呈现零重叠折行。
- **场景 C（Git、Diff 与 General 设置）**：
  - **`Git` 面板**：准确识别 `git version 2.43.0 (/usr/bin/git)`（`来源: 系统 PATH`、`版本受支持 (>= 2.30.0)`）；只读验证无效路径 `/nonexistent/git-bad` 显示明确错误提示，验证 `/usr/bin/git` 显示受支持状态；在隔离 `$HOME` 下保存全局身份（`Tine E2E Tester` / `tine-e2e@example.com`）确认写入 `$HOME/.gitconfig`，同时验证临时仓库 `.git/config` 原值（`Initial Author`）未被触碰。
  - **`Diff` 面板**：配置 `contextLines: 5`、`ignoreWhitespace: true`、`wordWrap: true` 并验证持久化至 `settings.json`；在 DiffViewer 中实测显示忽略空白只读警告条、隐藏纯空白变更、正确展开 5 行上下文，以及 Unified / Split / 实时切换下的清晰无重叠折行。
  - **`General` 面板**：实测 `confirmBeforeDiscard`（写入 `settings.json`）与 `restoreWorkspace`（写入 `repos.json`）开关切换与持久化均正常。
- **场景 D（每日滚动日志与诊断面板）**：
  - `Diagnostics` 面板准确展示 `v1.0.0`、`linux / x86_64`、`git version 2.43.0 (/usr/bin/git)`、`Git LFS: 未安装`、零遥测脱敏提示条及隔离配置/日志目录路径。
  - 验证磁盘滚动日志文件 `tine.2026-12-27.log` 正常生成并跨会话追加写入（Session 1 为 `177 B`，Session 2 增至 `354 B`），运行全程无 panic 或致命错误。
