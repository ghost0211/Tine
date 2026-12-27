# M3 Part 8：双语国际化（EN / zh-CN）与双语命令体系

本文档记录 Tine **M3 Part 8（国际化与双语命令体系）** 的架构设计、模块化词典组织、语言检测与区域格式化规则、全应用组件迁移、双语 Command Palette 与 CJK 搜索排序实现、持久化与自动化验证结果。

---

## 1. 阶段范围与非目标

### 本阶段交付范围

1. **零依赖、编译期类型安全的 i18n 框架（`src/i18n/**`）**：基于 React `useSyncExternalStore` 提供响应式语言切换、安全 `{param}` 占位符插值、系统语言跟随与 `document.documentElement.lang` 自动同步。
2. **5 大模块化双语词典（`en` + `zh-CN`）**：按 `common`、`core`、`git`、`commands`、`settings` 拆分为 5 对命名空间文件，总计 **2,421** 个唯一翻译键，编译期与单测双重保证 100% 键名与 `{placeholder}` 占位符一致。
3. **区域感知格式化（`Intl`）**：支持按当前解析语言动态格式化日期时间、相对时间、数字与文件字节大小，无缝接入 `src/lib/format.ts`。
4. **全应用 UI 迁移与实时语言响应**：覆盖主壳层、欢迎页、多标签、快速切换器、变更面板、Diff、命令日志、9 大设置面板，以及全部 10 个 Git 业务功能目录（45 个核心 Git 视图/弹窗/模型文件），切换语言即时生效且无需重启。
5. **双语 Command Palette 与 66 个命令体系**：在 M3 Part 7 的 59 个命令基础上新增 7 个 M3 Part 8–10 全局命令（总计 **66** 个强类型命令）；`zh-CN` 词典为全部命令同时提供中文关键词与英文别名，并针对 CJK 标题匹配优化排序打分算法。
6. **语言设置持久化与独立面板**：在 `settings.json` 中新增 `language.locale`（`"system" | "en" | "zh-CN"`），并在设置中心启用 `Language` 分类面板与实时区域格式预览。

### 明确非目标

- 引入第三方重型 i18n 运行时依赖或远程在线翻译拉取
- 自动翻译用户仓库内容（提交消息、分支名、文件路径或 Git 原始 `stderr`）
- 除英语（`en`）与简体中文（`zh-CN`）外的其他语言包（架构已预留扩展能力，后续可按命名空间增量接入）

---

## 2. 框架架构与核心模块

```text
src/i18n/
├── types.ts                  # LocalePreference / ResolvedLocale / TranslationKey / TranslationParams
├── locale.ts                 # resolveLocale / detectSystemLocale / toBcp47Locale / Intl 格式化函数
├── translate.ts              # 安全插值 interpolateMessage / tForLocale / 原型键安全与回退
├── commands.ts               # CommandId / Category / Context / 双语关键词强类型查询辅助
├── index.ts                  # useSyncExternalStore 响应式存储、t / useI18n / useTranslation、系统语言监听
├── i18n.test.ts              # 16 项完备单测（键一致性、占位符一致性、空值检查、命令覆盖与响应式切换）
└── locales/
    ├── index.ts              # 汇总 EN_MESSAGES / ZH_CN_MESSAGES / MESSAGES_BY_LOCALE
    ├── en/{common,core,git,commands,settings}.ts
    └── zh-CN/{common,core,git,commands,settings}.ts
```

### 关键实现要点

- **响应式存储（`src/i18n/index.ts`）**：通过 `useSyncExternalStore` 暴露 `useI18n()` / `useTranslation()`（返回 `{ locale, preference, setPreference, t }`），同时导出非 React 上下文使用的 `t(key, params?)` 与 `tForLocale(locale, key, params?)`。
- **系统语言监听（`attachSystemLanguageListener`）**：与 M3 Part 6 的 `attachSystemThemeListener` 保持一致的引用计数模式（兼容 React 19 StrictMode 双挂载），在 `App.tsx` 挂载一次，监听浏览器/WebView `languagechange` 事件并自动刷新解析语言。
- **DOM 语言同步（`syncDocumentLang`）**：语言初始化或切换时自动更新 `document.documentElement.lang`（`"en"` / `"zh-CN"`），确保字体回退与辅助技术准确识别文档语言。
- **安全插值（`src/i18n/translate.ts`）**：`interpolateMessage` 按字面替换 `{param}`，安全处理包含 `$` 符号的参数值，缺失参数保留原占位符不崩溃；查询采用自有属性校验避免原型链键污染，异常调用安全回退到英文文案或键名本身。

---

## 3. 语言解析与区域格式化

| 偏好值 (`LocalePreference`) | 解析行为 (`resolveLocale`) | `toBcp47Locale` |
| --- | --- | --- |
| `"system"`（默认） | 读取 `navigator.languages` / `navigator.language`；将 `zh`、`zh-CN`、`zh-Hans`、`zh-SG`、`zh-TW`、`zh-HK` 映射为 `"zh-CN"`，其余回退 `"en"` | `"en-US"` / `"zh-CN"` |
| `"en"` | 固定解析为 `"en"` | `"en-US"` |
| `"zh-CN"` | 固定解析为 `"zh-CN"` | `"zh-CN"` |

区域格式化函数统一由 `src/i18n/locale.ts` 实现并经由 `src/lib/format.ts` 兼容导出（保留可选 `locale` 参数）：

- `formatLocalizedDateTime` / `formatLocalizedDate` / `formatLocalizedTime`
- `formatLocalizedRelativeTime`（`formatCommitTime` 委托实现）
- `formatLocalizedNumber` / `formatLocalizedBytes`
- `conflictLabel` / `repoStateLabel` 同步切换至国际化词典

---

## 4. 模块化词典统计与翻译规范

编译期通过 `Record<NamespaceKey, string>` 强制 `zh-CN` 与 `en` 键集合完全一致，单测进一步校验 `{placeholder}` 集合一致、无空值/纯空白值且跨命名空间零键名冲突：

| 命名空间 | 英文 (`en`) 键数 | 简体中文 (`zh-CN`) 键数 | 覆盖范围 |
| --- | ---: | ---: | --- |
| `common` | 142 | 142 | 通用操作、状态、确认、时间单位与通用错误提示 |
| `core` | 371 | 371 | 应用壳层、欢迎页（含 Git 引导）、多标签、快速切换器、仓库管理器、本地变更、Diff、命令日志 |
| `git` | 1,289 | 1,289 | 分支/远程/标签/Stash、提交图、详情、Cherry-pick/Revert、Rebase、三方冲突合并、文件历史、Blame、代理、Submodule、Worktree、Git LFS |
| `commands` | 312 | 312 | 全部 66 个命令的标题/说明/双语搜索关键词、7 分类、16 上下文、命令面板 UI 与可用性/过期校验原因 |
| `settings` | 307 | 307 | 设置中心壳层与全部 9 大分类面板（含快捷键录制、语言、Git、Diff、更新与诊断） |
| **合计** | **2,421** | **2,421** | **双语共 4,842 条译文，100% 键与占位符一致** |

**术语一致性**：简体中文译文与 `README.md` 及 `docs/technical-proposal.md` 保持一致，对开发者高频标准术语（如 `Commit` / 提交、`Branch` / 分支、`Stage` / 暂存、`Rebase`、`Cherry-pick`、`Revert`、`Stash`、`Submodule`、`Worktree`、`Git LFS`、`Blame`、`Diff`）采用清晰自然的工程化表达，避免生硬直译。

---

## 5. 全应用迁移、实时响应与双语命令面板

### 迁移范围

- **核心壳层与工作区**：`App.tsx`、`WelcomeScreen.tsx`、`RepoTabBar.tsx`、`QuickSwitcher.tsx`、`RepoManagerDialog.tsx`、`ChangesPanel.tsx`、`SubmoduleChangeView.tsx`、`CommandLogDrawer.tsx`、`DiffViewer.tsx`、`usePatchControls.tsx`、`repoRefresh.ts`。
- **全部 10 个 Git 业务目录（45 个文件）**：`branches/`、`graph/`、`commit-operation/`、`rebase/`、`conflict/`、`history/`、`sync/`、`submodules/`、`worktrees/`、`lfs/`。
- **全部 9 个设置面板与命令体系**：`SettingsDialog.tsx`、`settingsRegistry.ts`、全部 9 个面板组件、`CommandPalette.tsx`、`commandPaletteModel.ts`、`commandContext.ts`、`commandRegistry.ts`、`keyboardShortcutsModel.ts`。

### 实时语言切换与 Memo 依赖治理

- 所有渲染本地化文本或调用 `@/lib/format` 辅助函数的组件均通过 `useI18n()` 订阅当前语言，确保切换语言时无需重新打开仓库或弹窗即可实时刷新。
- 对缓存计算与异步回调专门做了实时语言对齐：
  - `BlameViewer.tsx`：`buildBlameRows(result, t)` 将 `t` 纳入 `useMemo` 依赖，语言切换时即时刷新未提交行与来源提示；
  - `CommitOperationDialog.tsx`：`effectiveCommitOperationBlockers(..., t)` 响应 `t` 变化，并在渲染期调用 `classifyCommitOperationError(localError, t)`，避免重新触发 Git 预览请求。

### 66 个命令体系与双语 CJK 搜索排序

在 M3 Part 7 的 59 个命令基础上新增 7 个全局应用命令（默认无快捷键、在 Command Palette 中展示）：

| Command ID | 英文标题 | 简体中文标题 | 目标操作 |
| --- | --- | --- | --- |
| `app.openLanguageSettings` | Open Language Settings | 打开语言设置 | 打开 Settings → Language |
| `app.languageSystem` | Follow System Language | 跟随系统语言 | 设置 `language.locale = "system"` |
| `app.languageEnglish` | Switch Language to English | 切换语言为 English | 设置 `language.locale = "en"` |
| `app.languageZhCn` | Switch Language to Simplified Chinese | 切换语言为简体中文 | 设置 `language.locale = "zh-CN"` |
| `app.openGitSettings` | Open Git Settings | 打开 Git 设置 | 打开 Settings → Git |
| `app.openDiagnostics` | Open Diagnostics & Logs | 打开诊断与日志 | 打开 Settings → Diagnostics |
| `app.checkForUpdates` | Check for Updates | 检查更新 | 打开 Settings → Updates |

- **双语检索**：在 `zh-CN` 模式下，`getCommandKeywords(id, "zh-CN")` 同时返回中文关键词与英文别名，输入中文（如 `设置`、`诊断`、`更新`）或英文（如 `settings`、`language`、`diagnostics`）均可命中。
- **CJK 标题排序修复（`src/features/commands/commandPaletteModel.ts`）**：对 `CJK_RE` 词元屏蔽空格分隔的 `hasWordPrefix` 加分，并按标题紧凑长度与首次命中位置评分，确保中文搜索 `"设置"` 时 `"打开设置"` 稳居第 1 位，同时混合搜索 `"Git 设置"` 准确将 `"打开 Git 设置"` 排在第 1 位。

---

## 6. 持久化与 Language 设置面板

- **后端配置（`src-tauri/src/settings.rs` & `commands/settings.rs`）**：在 `settings.json` 中新增 `language: { locale: "system" | "en" | "zh-CN" }`（保留 `extra` 未知字段），提供 `update_language_settings` 与 `reset_language_settings` 两个受单调 `clientSeq` 保护的 IPC 命令。
- **前端状态（`src/stores/settingsStore.ts`）**：`language` 分区纳入 7 分区单飞保存队列，在加载、更新、回退与重置时自动同步调用 `setLocalePreference(settings.language.locale)`；未来版本只读模式下锁定语言写入。
- **Language 面板（`src/features/settings/LanguagePanel.tsx`）**：提供 `Follow System` / `English` / `简体中文` 三项单选卡片、当前检测到的系统语言标识以及日期时间、相对时间、数字与字节大小的实时格式化预览。

---

## 7. 自动化测试验证

- `pnpm typecheck`（`tsc --noEmit`）：**PASS（0 errors）**
- `pnpm test`（`vitest run`）：**35/35 测试文件，243/243 测试通过**（含 `src/i18n/i18n.test.ts` 16/16、`commandPaletteModel.test.ts` 5/5、`commandRegistry.test.ts`、`WelcomeScreen.test.tsx` 4/4、`settingsStore.test.ts`、`settingsModel.test.ts` 及全部 Git 业务单测）
- `pnpm build`（`tsc --noEmit && vite build`）：**PASS**
- `cargo test --workspace`：**337/337 测试通过**（`tine_lib` 62 + `tine-git` 275），全仓合计 **580 项自动化测试全部通过**
- 全仓静态审计：原始 Tailwind 调色板 / `#hex` 审计 **0 违规**、硬编码文案/属性审计 **0 残留**、`git diff --check` **CLEAN**

---

## 8. Linux 真实 Tauri 桌面验证

在 Linux x86_64 环境下解包真实发布的 `Tine_1.0.0_amd64.deb`（无 `TAURI_SIGNING_PRIVATE_KEY` 构建，11.75 MiB），使用隔离 `HOME` / `XDG_*` 目录与独立临时 Git 仓库，在 `xvfb-run`（`1360×860`）+ `dbus-run-session` 下完成逐屏视觉核验：

- **场景 A（双语实时切换与持久化）**：
  - 首次启动在 `LANG=en_US.UTF-8` 下进入英文 WelcomeScreen；打开 Settings → Language 后点击切换至 **简体中文**，Settings 全部 9 大分类导航、面板文案、WelcomeScreen 及打开临时仓库后的 Sidebar、Commit Graph、Local Changes、Diff（含本地化日期与相对时间格式）均无刷新即时切换，无文本截断或布局重叠。
  - 验证隔离目录 `settings.json` 持久化写入 `language.locale: "zh-CN"`；关闭并重新启动应用后（即使环境变量仍为 `LANG=en_US.UTF-8`）直接以简体中文界面启动，重启持久化与 Light / Dark 双主题渲染均正常。
- **场景 B（简体中文模式双语 Command Palette）**：
  - 在简体中文界面通过 `Ctrl+Shift+P` 唤起 Command Palette，实测中文检索（`设置` → `打开设置` 排第 1、`诊断` → `打开诊断与日志` 排第 1、`更新` → `检查更新…` 排第 1）与英文别名检索（`settings`、`language`、`diagnostics`）均准确命中，按 `Enter` 直接跳转至对应面板并执行成功。
