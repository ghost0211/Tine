# Tine

> A fast, lightweight, cross-platform Git desktop client — inspired by Fork, powered by Tauri 2, Rust, and React.

**Tine**（叉子的齿）是一款基于 **Tauri 2 + Rust + React** 构建的开源跨平台 Git 图形化客户端，追求大仓库下的极致响应速度与贴近日常高效工作流的交互体验。

## 核心特性规划

- **混合 Git 引擎**：高频只读对象与提交图遍历采用纯 Rust 的 `gix`（gitoxide），工作区状态与所有写操作统一封装系统 `git` CLI，兼顾性能与终端 100% 行为一致。
- **高性能提交图**：后端增量计算 Lane 布局 + 前端虚拟滚动，面向 10 万级提交仓库首屏秒开。
- **精细化变更管理**：结构化 Diff 视图，支持文件级、Hunk 级与行级暂存 / 取消暂存 / 丢弃。
- **进阶 Git 工作流**：可视化交互式 Rebase（拖拽编排与暂停恢复）、三方冲突合并解决、Blame 与单文件历史。
- **面向真实开发环境**：原生复用系统 Credential Helper / SSH / GPG，支持每仓库独立代理（适配内网代理场景），内置透明可查的 Git Command Log。

## 项目文档

- [技术方案与架构设计](docs/technical-proposal.md)

## 开发路线图

- [x] **M0 原型与性能验证**：Workspace 与 Tauri 2 脚手架、`tine-git` 核心能力（Git 检测 / `open_repo` / `status v2` / `gix` 分页图遍历与增量 Lane 布局）、虚拟滚动提交图与状态界面、100k 提交仓库基准压测
- [ ] **M1 日常可用**：暂存/提交、分支/远程/标签/Stash、Fetch/Pull/Push（含进度与取消）、Diff、文件监听、Command Log
- [ ] **M2 核心体验对标**：行/块级暂存、交互式 Rebase、三方冲突合并、Cherry-pick / Revert、Blame
- [ ] **M3 打磨与 1.0 发布**：多标签多仓库、每仓库代理、Submodule / Worktree / LFS、主题/快捷键/i18n、自动更新与多平台安装包

### M1 当前进度

- [x] 整文件暂存、取消暂存、丢弃、Commit / Amend、工作区及历史提交的统一与并排 Diff
- [x] 本地分支创建、切换、重命名和安全删除，从已有远程跟踪引用创建本地跟踪分支
- [x] 轻量与附注标签的创建、重命名和删除，远程仓库的添加、重命名、修改主 URL 和移除
- [ ] Fetch / Pull / Push、Stash、文件监听和命令日志完善

在侧边栏点分组右侧的 `+` 新建，悬停或用键盘聚焦条目可查看操作。创建分支或标签时默认使用历史视图中选中的提交，未选中时使用 HEAD。重命名附注标签会保留原标签对象、内部名称和签名。

远程配置操作只修改本地仓库。添加远程后需要先在终端执行 `git fetch <远程名>`，再按 F5 刷新，才能从远程分支创建跟踪分支。请使用 SSH 或系统凭据助手。

## 快速开始

```bash
# 安装前端依赖
pnpm install

# 启动 Tauri 桌面开发模式
pnpm tauri dev

# 运行 Rust 单元与集成测试
cargo test --workspace

# 运行 100k 提交仓库图遍历与 Lane 布局基准测试
cargo run --release -p tine-git --example bench_100k

# 前端类型检查、单测与构建
pnpm typecheck && pnpm test && pnpm build
```

## 环境要求（开发）

- Git `>= 2.30`
- Rust（stable）
- Node.js `>= 20` & `pnpm`
- Linux 开发需安装 Tauri 2 系统依赖（如 `webkit2gtk-4.1`）

## License

[MIT](LICENSE) © 2026 ghost0211
