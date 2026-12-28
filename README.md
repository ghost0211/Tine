# Tine

[![Release](https://img.shields.io/github/v/release/ghost0211/Tine?label=Release)](https://github.com/ghost0211/Tine/releases/latest)
[![CI](https://github.com/ghost0211/Tine/actions/workflows/ci.yml/badge.svg)](https://github.com/ghost0211/Tine/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey)](https://github.com/ghost0211/Tine/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> A fast, lightweight, cross-platform Git desktop client — inspired by Fork, powered by Tauri 2, Rust, and React.

**Tine v1.1.0**（叉子的齿）是一款基于 **Tauri 2 + Rust + React** 构建的开源跨平台 Git 桌面客户端，结合纯 Rust 的 `gix`（gitoxide）与系统 `git` CLI 混合引擎，在大仓库下兼顾极致响应速度与原生行为一致性。开箱即用，涵盖多仓库工作区、高性能提交图、行/块级暂存、交互式 Rebase、三方冲突合并、每仓库独立代理与签名应用内自动更新。

## 下载与安装

前往 [GitHub Releases（最新版）](https://github.com/ghost0211/Tine/releases/latest) 或 [全部历史版本](https://github.com/ghost0211/Tine/releases) 获取预编译安装包：

| 平台 | 官方安装包 | 说明 |
| --- | --- | --- |
| **Windows (x86_64)** | NSIS `.exe`（推荐） / `.msi` | NSIS `.exe` 支持应用内 `passive` 平滑自动更新 |
| **Linux (x86_64)** | `.AppImage` / `.deb` | `.AppImage` 支持应用内自动更新；`.deb` 适用于 Debian / Ubuntu |
| **macOS** | 暂未附带预编译 `.dmg` | 因 CI macOS runner 拥堵暂未随发布提供，请参考「[从源码构建与开发](#从源码构建与开发)」本地执行 `pnpm tauri build` |

**校验安装包完整性（`SHA256SUMS.txt`）**：将安装包与发布页的 `SHA256SUMS.txt` 下载至同一目录后执行：

```bash
# Linux
sha256sum -c --ignore-missing SHA256SUMS.txt
```

```powershell
# Windows (PowerShell)
$file = "Tine_1.1.0_x64-setup.exe"
$actual = (Get-FileHash ".\$file" -Algorithm SHA256).Hash.ToLower()
$expected = (Select-String -Path ".\SHA256SUMS.txt" -Pattern "  $([regex]::Escape($file))$").Line.Split(" ")[0]
if ($actual -eq $expected) { "OK: $file" } else { throw "MISMATCH: expected $expected, got $actual" }
```

**签名应用内自动更新（`v1.1.0+`）**：内置官方 minisign 公钥，安装前自动校验 `latest.json` 与 `.sig` 签名。应用启动时自动检测更新并在顶部展示交互式横幅，也可通过 `帮助 → 检查更新…` 或 `设置 → Updates` 手动检查；支持 Windows NSIS `passive` 与 Linux `.AppImage` 升级，一键重启前会自动保护进行中的 Git 写操作与未保存的冲突编辑。

## 核心功能

### 界面与效率

- **单行融合标题栏与紧凑菜单**：Windows 无原生标题栏融合标签栏（Linux 保留原生装饰），提供 `文件` / `仓库` / `视图` / `帮助` 4 个紧凑菜单（窄屏自动收折）与 `关于 Tine` 弹窗。
- **多标签多仓库工作区**：每仓库独立筛选、选中状态与提交草稿，支持收藏分组、快速切换器、标签拖拽排序及后台挂起自动释放只读会话。
- **66 命令双语 Command Palette 与自定义快捷键**：支持中英文关键词检索与最近命令提升，提供快捷键录制器、上下文互斥冲突检测与全界面动态提示。
- **主题、排版与双语界面**：浅色 / 深色 / 跟随系统语义化主题（含 CodeMirror 6 动态双主题）、可配置 UI 与代码字体字号，以及 **English / 简体中文** 实时切换。

### 日常 Git 工作流

- **高性能提交图**：`gix` 分页遍历 + 增量 Lane 布局 + 虚拟滚动，10 万级提交仓库首屏秒开，支持筛选、排序与零截断快捷键搜索。
- **行 / 块级暂存与丢弃**：Unified / Side-by-Side Diff 支持文件、Hunk 与行级暂存、取消暂存及确认丢弃，可调上下文行数、忽略空白（`-w`）与自动折行。
- **Commit / Amend 与引用管理**：完整 Commit / Amend 工作流，支持本地/远程分支、轻量与附注标签、远程仓库及 Stash 管理。
- **网络同步与自动监听**：Fetch / Pull / Push 实时流式进度与随时取消，活动仓库自动监听工作区与 Git 引用变化。

### 进阶历史与冲突

- **可视化交互式 Rebase**：拖拽或键盘编排 `pick` / `reword` / `edit` / `squash` / `fixup` / `drop`，内置提交消息编辑及暂停/继续/跳过/中止状态横幅。
- **CodeMirror 6 三方冲突合并**：Ours / Base / Theirs 只读对照与 Result 代码编辑，支持逐块解决、保存与标记解决分离、防覆盖校验及特殊文件安全降级。
- **Cherry-pick 与 Revert**：支持单提交应用与反向提交、合并提交 Mainline Parent 选择、`-x` 来源记录、空结果识别与冲突闭环。
- **单文件历史与行级 Blame**：独立文件历史工作区支持 `--follow` 重命名追踪与只读历史文件/Diff 查看；虚拟化行级 Blame 支持工作区未提交行标注与 Previous Revision 连续追溯。

### 仓库与企业环境

- **每仓库独立 HTTP/HTTPS 代理**：支持跟随系统 / 禁用直连 / 自定义代理（适配企业内网与 NTLM 本地转发），子进程级注入不改动 `.git/config`，支持 `ls-remote` 连接测试与全链路脱敏。
- **Submodule 与 Worktree 管理**：子模块组合状态、嵌套懒加载、Init/Update/Sync/Add/Deinit/Remove 与独立标签打开；工作树多模式创建、分支占用感知、Lock/Move/Safe Remove/Prune 与跨工作树协同刷新。
- **Git LFS 集成**：可选系统 `git-lfs` 探测与纯 Rust 指针解析，支持仓库级安全初始化、`.gitattributes` 追踪规则、虚拟化大文件列表及按需 Fetch / Pull / Checkout。
- **系统集成与本地诊断**：原生复用系统 Credential Helper / SSH / GPG；内置 500 条可搜索 Command Log、7 日本地滚动日志（零遥测）与一键导出脱敏诊断包。

## 常用快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl/Cmd+Shift+P` | 打开命令面板（Command Palette） |
| `Ctrl/Cmd+K` | 快速切换仓库 |
| `Ctrl/Cmd+O` | 打开本地仓库 |
| `Ctrl/Cmd+,` | 打开全局设置 |
| `Ctrl/Cmd+W` | 关闭当前仓库标签 |
| `F5` | 刷新当前仓库 |
| `Space` | 暂存 / 取消暂存选中文件（Local Changes） |
| `Ctrl/Cmd+Enter` | 提交暂存更改（Commit Message） |
| `Ctrl/Cmd+F` | 聚焦提交搜索（提交历史）/ 查找文本（冲突编辑器） |
| `F7` / `Shift+F7` | 跳转下一个 / 上一个冲突块（三方冲突编辑器） |

> 所有快捷键均可在 **设置 → Keyboard Shortcuts** 中自定义或重置。

## 从源码构建与开发

```bash
# 安装依赖并启动 Tauri 桌面开发模式
pnpm install
pnpm tauri dev

# 从源码构建当前平台桌面安装包（Windows / Linux / macOS）
pnpm tauri build

# 运行 Rust 与前端测试、类型检查及构建
cargo test --workspace
pnpm typecheck && pnpm test && pnpm build

# 运行性能基准测试（100k 提交图与文件历史 / Blame）
cargo run --release -p tine-git --example bench_100k
cargo run --release -p tine-git --example bench_history
```

### 环境要求

- **Git** `>= 2.30`（可选安装 **Git LFS** `>= 2.0` 以启用大文件管理）
- **Rust**（stable）、**Node.js** `>= 20` 与 **pnpm**
- **Linux** 需安装 Tauri 2 系统依赖（如 `webkit2gtk-4.1`）

## 文档与架构

- [变更日志（CHANGELOG）](CHANGELOG.md)
- [技术方案与架构设计](docs/technical-proposal.md)
- [维护者发布与签名指南](docs/release-guide.md)

<details>
<summary>开发归档与设计文档</summary>

- [核心工作流综合验收记录](docs/m2-acceptance.md)
- [多仓库工作区、独立状态与后台挂起](docs/m3-part1-workspaces.md)
- [每仓库 HTTP/HTTPS 代理配置](docs/m3-part2-proxy.md)
- [Submodule 子模块管理](docs/m3-part3-submodules.md)
- [Git Worktree 工作树管理](docs/m3-part4-worktrees.md)
- [Git LFS 大文件管理](docs/m3-part5-lfs.md)
- [全局设置中心与主题系统](docs/m3-part6-settings-theme.md)
- [自定义快捷键体系与命令面板](docs/m3-part7-shortcuts-command-palette.md)
- [双语国际化（EN / zh-CN）与双语命令体系](docs/m3-part8-i18n.md)
- [Git 路径与身份、Diff 偏好与本地诊断](docs/m3-part9-settings-diagnostics.md)
- [自动更新与多平台发布流水线](docs/m3-part10-release-v1.md)

</details>

## License

[MIT](LICENSE) © 2026 ghost0211
