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
- [x] **M1 日常可用**：暂存/提交、分支/远程/标签/Stash、Fetch/Pull/Push（含进度与取消）、Diff、文件监听、Command Log
- [ ] **M2 核心体验对标**：行/块级暂存、交互式 Rebase、三方冲突合并、Cherry-pick / Revert、Blame
- [ ] **M3 打磨与 1.0 发布**：多标签多仓库、每仓库代理、Submodule / Worktree / LFS、主题/快捷键/i18n、自动更新与多平台安装包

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

### M2 当前进度

- [x] 在统一和并排 Diff 中按行或按块暂存、取消暂存和丢弃改动
- [x] 交互式 Rebase：拖拽/键盘编排、六种操作、内置提交信息编辑、冲突与 Edit 暂停恢复
- [x] Rebase / Merge / Cherry-pick / Revert 仓库操作状态横幅与 Continue / Skip / Abort

在 **Local Changes** 中打开文件，点击行号旁的复选框选择改动，按住 Shift 点击可跨块连续选择。并排视图里的删除行和新增行可以分别选中。切换视图会保留选区。使用 **Stage Selected** 暂存选中行，在暂存区使用 **Unstage Selected** 撤回。每个块的标题栏也提供整块操作。

**Discard** 只作用于工作区，需要确认。丢弃未跟踪文件的全部行会删除该文件。写入前会重新检查当前差异，内容已变化时需要重新选择。行和块操作仅适用于已完整加载的 UTF-8 普通文本差异，历史提交只读。

在 **Commit History** 中选中一个提交作为基准，点击 **Interactive Rebase...** 编辑该提交之后的提交计划。计划编辑器支持拖拽或 `Alt+↑/↓` 调整顺序，并可选择 `pick`、`reword`、`edit`、`squash`、`fixup`、`drop` 六种操作；执行前会校验非法计划、显示改写风险并要求确认。`reword`、`squash` 以及冲突后继续时由内置消息编辑器接管，不依赖系统 Vim/Notepad，也不会调用临时脚本。

Rebase 暂停在冲突或 `edit` 时，顶部状态横幅会显示进度与暂停原因，可打开 **Local Changes** 解决并暂存冲突后继续（Continue），或跳过当前提交（Skip）与中止（Abort）。Merge、Cherry-pick、Revert 也会显示对应横幅，并只提供 Git 实际支持的操作。应用重启后会从 Git 元数据恢复进行中的 Rebase 状态。

目前仅支持在工作区干净、已检出本地分支且所选范围不含合并提交时启动交互式 Rebase。取消初始计划不会改写历史。提交信息编辑超时会关闭编辑器，保留已暂存的冲突解决结果，可从横幅继续。**Skip** 和 **Abort** 均需再次确认，可能丢弃当前步骤的改动。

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
