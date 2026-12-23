# M2 综合验收记录

2026-12-23 在 Linux x86_64 上完成验收。基线为 `f8bab9e`，修复和回归测试见 [c7f7db4](https://github.com/ghost0211/Tine/commit/c7f7db4)。[技术方案第 9 节](technical-proposal.md#9-里程碑与验收标准dod) 的两项 M2 条件均已通过。

## 验收条件与证据

| 条件 | 验证方式 | 结果 |
| --- | --- | --- |
| 行级暂存通过换行与边界测试 | 在真实临时仓库按行和按块暂存、取消暂存、丢弃。覆盖 LF/CRLF 混合、无末尾换行、跨块选区、特殊路径、过期选区和 Git 换行转换 | 两种 Git 配置下通过。合并冲突期间操作另一个文件后，原文件字节、未合并索引三阶段和 `MERGE_HEAD` 均保持不变 |
| 在 UI 完成含冲突的交互式 Rebase | 在 Tauri 中取消并重开计划、拖拽调整顺序、丢弃前置修改、解决冲突、编辑提交信息并继续 | 回到 `main`，历史只保留基准和目标提交。可打开改写后的 File History 和 Blame，重启后恢复也通过 |

## 桌面验证

使用 Xvfb 运行 Linux Tauri 调试程序，通过 WebView 的 DOM 事件操作界面。每组使用独立临时仓库。恢复场景在两个进程间复用同一个仓库。共 11 组，均核对了 Git 最终状态并通过 `git fsck --no-dangling`。

| 场景 | 组数 | 检查结果 |
| --- | ---: | --- |
| 按行选择与 Blame | 1 | Unified 和 Split 间保留选区。暂存、撤销暂存、丢弃另一行并暂存整块后，Blame 将尚未提交的行标为未提交 |
| 交互式 Rebase | 3 | 常规计划、拖拽重排、冲突暂停后重启均能通过三方编辑器解决冲突，撤销、重做、保存和继续有效 |
| Rebase 与其他视图或客户端交互 | 2 | 从文件历史打开冲突列表后可中止并恢复原始 HEAD。外部暂存冲突解决结果后，旧中止请求返回 `staleSnapshot`，继续操作保留手工内容 |
| Cherry-pick 与 Revert | 5 | 两种冲突均可解决并继续。Cherry-pick 的 Skip 和 Abort 均检查未保存内容。合并提交切换 Parent 时预览随之更新，按 Parent 2 执行 Revert 后文件树符合预期 |

## 复现含冲突的 Rebase

仅在新建的临时仓库运行以下 Bash 命令。应用启动后打开最后输出的目录。

```bash
(
  set -eu
  cd "$(mktemp -d)"
  git init -q -b main
  git config user.name 'Tine Test'
  git config user.email 'test@example.com'
  for value in seed one two; do
    printf '%s\n' "$value" > readme.md
    git add readme.md
    git commit -qm "$value"
  done
  pwd
)
```

1. 在 Commit History 选中 `seed`，打开 Interactive Rebase。把 `two` 拖到第一行，保留 pick，把 `one` 设为 drop，检查计划并确认。
2. 等待冲突横幅。可在这里关闭应用，重新启动并打开该仓库。也可先查看 `seed` 的文件历史，再从横幅打开 Local Changes。
3. 打开 `readme.md` 冲突编辑器。选择 Accept Theirs，确认结果为 `two`，撤销后重做，点击 Save & Mark Resolved。
4. 点击 Continue，在内置消息编辑框输入 `resolved second` 并保存。查看该提交的文件历史和 Blame。
5. 在临时仓库内检查 `git log --format=%s` 依次输出 `resolved second` 和 `seed`，`git show HEAD:readme.md` 输出 `two`，`git status --porcelain` 与 `git ls-files -u` 均无输出。

## 自动检查与范围

本地使用 Git 2.43.0、Cargo 1.98.0、Node.js 22.23.2 和 pnpm 11.20.0。Rust 工作区 186 项测试在默认配置及 `core.autocrlf=true` 下各通过一遍。前端 78 项测试通过。跨平台结果见 [GitHub Actions](https://github.com/ghost0211/Tine/actions/workflows/ci.yml)。

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.autocrlf GIT_CONFIG_VALUE_0=true cargo test --workspace --locked
cargo build --workspace --locked
pnpm typecheck
pnpm test
pnpm build
cargo run --release --locked -p tine-git --example bench_history
```

本机单次 Release 后端基准生成 1,004 条文件历史，共 21 页。首屏 2.05 ms，后续平均 0.57 ms/页，10,000 行 Blame 10.75 ms。耗时不含界面渲染。

Windows 的验证范围为 CI 的 Rust 检查。此次未实测 Windows 和 macOS 桌面界面。重命名追踪沿用 Git 启发式，重复行或改写行可能只能近似定位。操作快照按步骤、暂停提交、分支和冲突状态校验，外部 Git 进程仍可独立写入仓库。
