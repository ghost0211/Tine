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
- [x] 三方冲突合并编辑器：Ours / Base / Theirs 只读对照、CodeMirror 6 结果编辑、逐块解决、撤销重做与冲突块位置跟踪
- [x] 冲突保存与标记解决分离、过期快照保护、换行符/BOM 保留、二进制/修改删除/大文件/特殊文件降级处理
- [x] Rebase / Merge / Cherry-pick / Revert 的冲突解决与继续操作，以及 Stash 冲突处理
- [x] 单提交 Cherry-pick / Revert：提交历史右键菜单与提交详情入口、合并提交 Mainline Parent 选择、Cherry-pick `-x`、原生 Revert 消息、空结果提示与冲突闭环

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
