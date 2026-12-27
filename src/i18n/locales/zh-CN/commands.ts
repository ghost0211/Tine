import type { CommandsTranslationKey } from "../en/commands";

/**
 * Simplified Chinese translations for Command Palette & Keyboard Shortcuts.
 * CRITICAL: Every command's `.keywords` retains English aliases alongside Chinese
 * search terms so users can search seamlessly in either English or Chinese.
 */
export const zhCNCommands: Record<CommandsTranslationKey, string> = {
  // Command Palette UI
  "palette.ariaLabel": "命令面板",
  "palette.placeholder": "输入命令名称、分类或快捷键…",
  "palette.searchAria": "搜索命令",
  "palette.clear": "清除",
  "palette.clearAria": "清除搜索",
  "palette.closeAria": "关闭命令面板",
  "palette.listAria": "命令列表",
  "palette.unavailablePrefix": "不可用：{reason}",
  "palette.defaultUnavailable": "此命令当前不可用。",
  "palette.emptyTitle": "没有匹配的命令",
  "palette.emptyHint": "请尝试输入操作名称、分类或快捷键（支持中英文搜索）。",
  "palette.recentBadge": "最近",
  "palette.footerHint": "↑↓ 导航 · Enter 执行 · Esc 关闭",
  "palette.commandCount": "共 {count} 条命令",

  // Command Categories (7)
  "command.category.application": "应用",
  "command.category.repository": "仓库",
  "command.category.graph": "提交图",
  "command.category.changes": "本地变更",
  "command.category.diff": "Diff 差异",
  "command.category.conflict": "冲突解决",
  "command.category.repoManagement": "仓库管理",

  // Command Contexts (16)
  "command.context.global": "全局",
  "command.context.welcome": "欢迎页",
  "command.context.repository": "仓库",
  "command.context.repoTabs": "仓库标签页",
  "command.context.commitGraph": "提交历史",
  "command.context.graphSearch": "提交搜索",
  "command.context.localChanges": "本地变更",
  "command.context.changesFileList": "变更文件列表",
  "command.context.stagedList": "已暂存文件",
  "command.context.unstagedList": "未暂存文件",
  "command.context.commitMessage": "提交信息",
  "command.context.diff": "Diff 查看器",
  "command.context.diffLineSelection": "Diff 行选区",
  "command.context.fileHistory": "文件历史",
  "command.context.blame": "Blame",
  "command.context.conflictEditor": "冲突编辑器",

  // Common availability & shortcut validation messages
  "command.reason.unavailableInContext": "在当前上下文中不可用。",
  "command.reason.desktopOnly": "仅在 Tauri 桌面应用中可用。",
  "command.reason.settingsReadOnly": "设置为只读状态。",
  "command.reason.openRepoFirst": "请先打开一个仓库。",
  "command.reason.noRepoToClose": "没有可关闭的仓库标签页。",
  "command.reason.needTwoRepos": "至少打开两个仓库后才能切换标签页。",
  "command.reason.tabNotOpen": "第 {num} 个仓库标签页尚未打开。",
  "command.reason.snapshotStale":
    "打开命令面板后仓库状态已变化，请重新打开命令面板后再试。",
  "command.reason.unknownCommand": "未知命令。",
  "command.reason.unknownCommandWithId": "未知命令：{id}",
  "command.reason.closeActiveDialog": "请先关闭当前弹窗，再执行此命令。",
  "command.reason.activeRepoChanged": "执行命令前当前活动仓库已切换。",
  "command.reason.targetRepoClosed": "目标仓库已关闭。",
  "command.reason.conflictFileChanged": "执行命令前当前冲突文件已发生变化。",
  "command.reason.repoStatusChanged":
    "仓库状态已发生变化，请确认变更后重新打开命令面板。",
  "command.reason.diffChanged":
    "打开命令后 Diff 内容已发生变化，请重新选择行后再试。",
  "command.reason.notAvailableRightNow": "此命令当前不可用。",
  "command.validation.unsupported": "不支持或不完整的快捷键组合。",
  "command.validation.escapeReserved":
    "单独的 Escape 键保留用于关闭弹窗和取消输入。",
  "command.validation.tabReserved":
    "Tab 和 Shift+Tab 保留用于键盘焦点导航。",
  "command.validation.altF4Reserved":
    "Alt+F4 为操作系统保留的关闭窗口快捷键。",
  "command.validation.macReserved":
    "⌘{key} 为 macOS 保留的系统窗口管理快捷键。",
  "command.validation.printableNeedsMod":
    "单个可打印字符不能直接作为快捷键，请搭配 Ctrl、Alt 或 Cmd 修饰键。",
  "command.validation.editableNeedsMod":
    "在文本输入框或冲突编辑器中生效的命令必须包含修饰键（Ctrl/Alt/Cmd）或功能键（F1–F12）。",
  "command.validation.standardEditingError":
    "编辑器内禁止覆盖标准文本编辑快捷键（{shortcut}）。",
  "command.validation.standardEditingWarning":
    "{shortcut} 是标准文本编辑快捷键；在输入框或编辑器中输入时它仍将保持默认编辑行为。",
  "command.validation.broadScopeWarning":
    "在宽泛作用域绑定 {key} 不会覆盖已聚焦的输入框、按钮或复选框行为。",
  "command.validation.unmodifiedNavWarning":
    "无修饰键的 {key} 可能会与部分视图的列表导航冲突。",

  // ── All 59 Commands (Bilingual keywords: Chinese + English aliases) ─────
  // Application (10)
  "command.item.app.openCommandPalette.title": "命令面板",
  "command.item.app.openCommandPalette.description": "搜索并执行任意可用的 Tine 命令",
  "command.item.app.openCommandPalette.keywords":
    "命令面板, 命令, 操作, 搜索, 运行, command palette, palette, commands, actions, search, run",

  "command.item.app.openSettings.title": "打开设置",
  "command.item.app.openSettings.description": "打开全局应用偏好设置",
  "command.item.app.openSettings.keywords":
    "设置, 偏好, 配置, 选项, 外观, 主题, 语言, open settings, settings, preferences, config, options, appearance, theme, language",

  "command.item.app.openKeyboardShortcuts.title": "打开键盘快捷键",
  "command.item.app.openKeyboardShortcuts.description":
    "查看、搜索和自定义键盘快捷键",
  "command.item.app.openKeyboardShortcuts.keywords":
    "快捷键, 按键绑定, 热键, 键盘, 设置, open keyboard shortcuts, keybindings, hotkeys, keys, bindings, shortcuts, settings",

  "command.item.repository.open.title": "打开仓库…",
  "command.item.repository.open.description":
    "浏览并在新标签页中打开本地 Git 仓库",
  "command.item.repository.open.keywords":
    "打开仓库, 浏览, 文件夹, 添加仓库, 本地仓库, open repository, browse, folder, add repo, open local",

  "command.item.app.manageRepositories.title": "管理仓库…",
  "command.item.app.manageRepositories.description":
    "管理最近仓库、收藏夹与分组",
  "command.item.app.manageRepositories.keywords":
    "管理仓库, 仓库列表, 收藏, 分组, 最近, manage repositories, repos, favorites, groups, recent, manager",

  "command.item.repository.quickSwitch.title": "快速切换仓库",
  "command.item.repository.quickSwitch.description":
    "在已打开、收藏和最近的仓库之间快速跳转",
  "command.item.repository.quickSwitch.keywords":
    "快速切换, 切换仓库, 跳转, 标签页, 最近, quick switch repository, switcher, jump, repo, tab, recent",

  "command.item.view.commandLog.title": "切换命令日志",
  "command.item.view.commandLog.description":
    "显示或隐藏底部 Git 命令日志抽屉",
  "command.item.view.commandLog.keywords":
    "命令日志, 控制台, 输出, 诊断, 抽屉, toggle command log, console, output, git log, diagnostics, drawer, show command log",

  "command.item.app.themeLight.title": "切换至浅色主题",
  "command.item.app.themeLight.description": "立即应用浅色界面配色",
  "command.item.app.themeLight.keywords":
    "浅色主题, 亮色, 白天, 外观, 颜色, switch to light theme, appearance, color, bright, day, light mode",

  "command.item.app.themeDark.title": "切换至深色主题",
  "command.item.app.themeDark.description": "立即应用深蓝灰暗色界面配色",
  "command.item.app.themeDark.keywords":
    "深色主题, 暗色, 夜间, 外观, 颜色, switch to dark theme, appearance, color, night, dark mode",

  "command.item.app.themeSystem.title": "跟随系统主题",
  "command.item.app.themeSystem.description":
    "自动匹配操作系统的浅色或深色模式偏好",
  "command.item.app.themeSystem.keywords":
    "系统主题, 自动主题, 跟随系统, 外观, follow system theme, appearance, auto, os, system theme",

  "command.item.app.openLanguageSettings.title": "打开语言设置",
  "command.item.app.openLanguageSettings.description":
    "选择界面显示语言与区域格式偏好",
  "command.item.app.openLanguageSettings.keywords":
    "语言设置, 显示语言, 中文, 英文, 国际化, open language settings, language, locale, i18n, chinese, english, settings",

  "command.item.app.languageSystem.title": "跟随系统语言",
  "command.item.app.languageSystem.description":
    "自动匹配操作系统的显示语言设置",
  "command.item.app.languageSystem.keywords":
    "系统语言, 自动语言, 跟随系统, 语言, follow system language, language, locale, auto, os, system language",

  "command.item.app.languageEnglish.title": "切换语言为 English",
  "command.item.app.languageEnglish.description": "立即将 Tine 界面切换为英文",
  "command.item.app.languageEnglish.keywords":
    "英文, 英语, 切换语言, 语言, switch language to english, language, locale, en, english",

  "command.item.app.languageZhCn.title": "切换语言为简体中文",
  "command.item.app.languageZhCn.description": "立即将 Tine 界面切换为简体中文",
  "command.item.app.languageZhCn.keywords":
    "简体中文, 中文, 汉语, 切换语言, 语言, switch language to chinese, language, locale, zh, zh-cn, chinese, simplified chinese",

  "command.item.app.openGitSettings.title": "打开 Git 配置",
  "command.item.app.openGitSettings.description":
    "配置自定义 Git 可执行文件路径与全局提交者身份",
  "command.item.app.openGitSettings.keywords":
    "Git 设置, Git 配置, 可执行文件, 路径, 全局身份, 用户名, 邮箱, open git settings, git, executable, path, identity, user.name, user.email, settings",

  "command.item.app.openDiagnostics.title": "打开诊断与日志",
  "command.item.app.openDiagnostics.description":
    "查看运行环境、本地滚动日志并导出脱敏诊断报告",
  "command.item.app.openDiagnostics.keywords":
    "诊断, 日志, 导出诊断包, 报告, 排查, open diagnostics, diagnostics, logs, export, bundle, support, debug, settings",

  "command.item.app.checkForUpdates.title": "检查更新…",
  "command.item.app.checkForUpdates.description":
    "打开更新设置以检查发布通道与新版本",
  "command.item.app.checkForUpdates.keywords":
    "检查更新, 升级, 版本, 发布通道, 更新, check for updates, update, upgrade, version, release, channel, check",

  // Repository (16)
  "command.item.repository.refresh.title": "刷新仓库",
  "command.item.repository.refresh.description":
    "重新加载仓库状态、分支、提交图和 Diff",
  "command.item.repository.refresh.keywords":
    "刷新, 重新加载, 更新状态, refresh repository, reload, sync status, update, f5",
  "command.item.repository.refresh.unavailable": "请先打开一个仓库。",

  "command.item.repository.close.title": "关闭当前仓库",
  "command.item.repository.close.description": "关闭当前活动的仓库标签页",
  "command.item.repository.close.keywords":
    "关闭仓库, 关闭标签页, 退出仓库, close current repository, close tab, exit repo",
  "command.item.repository.close.unavailable": "没有可关闭的仓库标签页。",

  "command.item.repository.nextTab.title": "下一个仓库标签页",
  "command.item.repository.nextTab.description": "切换到下一个已打开的仓库标签页",
  "command.item.repository.nextTab.keywords":
    "下一个标签页, 切换标签, 仓库标签, next repository tab, tab, cycle, forward, switch",
  "command.item.repository.nextTab.unavailable":
    "至少打开两个仓库后才能切换标签页。",

  "command.item.repository.previousTab.title": "上一个仓库标签页",
  "command.item.repository.previousTab.description":
    "切换到上一个已打开的仓库标签页",
  "command.item.repository.previousTab.keywords":
    "上一个标签页, 切换标签, 仓库标签, previous repository tab, tab, cycle, back, switch",
  "command.item.repository.previousTab.unavailable":
    "至少打开两个仓库后才能切换标签页。",

  "command.item.repository.activateTab1.title": "激活仓库标签页 1",
  "command.item.repository.activateTab1.description":
    "直接切换到第 1 个已打开的仓库标签页",
  "command.item.repository.activateTab1.keywords":
    "标签页, 切换, 仓库, 1, activate repository tab 1, tab, switch, repository",
  "command.item.repository.activateTab1.unavailable":
    "第 1 个仓库标签页尚未打开。",

  "command.item.repository.activateTab2.title": "激活仓库标签页 2",
  "command.item.repository.activateTab2.description":
    "直接切换到第 2 个已打开的仓库标签页",
  "command.item.repository.activateTab2.keywords":
    "标签页, 切换, 仓库, 2, activate repository tab 2, tab, switch, repository",
  "command.item.repository.activateTab2.unavailable":
    "第 2 个仓库标签页尚未打开。",

  "command.item.repository.activateTab3.title": "激活仓库标签页 3",
  "command.item.repository.activateTab3.description":
    "直接切换到第 3 个已打开的仓库标签页",
  "command.item.repository.activateTab3.keywords":
    "标签页, 切换, 仓库, 3, activate repository tab 3, tab, switch, repository",
  "command.item.repository.activateTab3.unavailable":
    "第 3 个仓库标签页尚未打开。",

  "command.item.repository.activateTab4.title": "激活仓库标签页 4",
  "command.item.repository.activateTab4.description":
    "直接切换到第 4 个已打开的仓库标签页",
  "command.item.repository.activateTab4.keywords":
    "标签页, 切换, 仓库, 4, activate repository tab 4, tab, switch, repository",
  "command.item.repository.activateTab4.unavailable":
    "第 4 个仓库标签页尚未打开。",

  "command.item.repository.activateTab5.title": "激活仓库标签页 5",
  "command.item.repository.activateTab5.description":
    "直接切换到第 5 个已打开的仓库标签页",
  "command.item.repository.activateTab5.keywords":
    "标签页, 切换, 仓库, 5, activate repository tab 5, tab, switch, repository",
  "command.item.repository.activateTab5.unavailable":
    "第 5 个仓库标签页尚未打开。",

  "command.item.repository.activateTab6.title": "激活仓库标签页 6",
  "command.item.repository.activateTab6.description":
    "直接切换到第 6 个已打开的仓库标签页",
  "command.item.repository.activateTab6.keywords":
    "标签页, 切换, 仓库, 6, activate repository tab 6, tab, switch, repository",
  "command.item.repository.activateTab6.unavailable":
    "第 6 个仓库标签页尚未打开。",

  "command.item.repository.activateTab7.title": "激活仓库标签页 7",
  "command.item.repository.activateTab7.description":
    "直接切换到第 7 个已打开的仓库标签页",
  "command.item.repository.activateTab7.keywords":
    "标签页, 切换, 仓库, 7, activate repository tab 7, tab, switch, repository",
  "command.item.repository.activateTab7.unavailable":
    "第 7 个仓库标签页尚未打开。",

  "command.item.repository.activateTab8.title": "激活仓库标签页 8",
  "command.item.repository.activateTab8.description":
    "直接切换到第 8 个已打开的仓库标签页",
  "command.item.repository.activateTab8.keywords":
    "标签页, 切换, 仓库, 8, activate repository tab 8, tab, switch, repository",
  "command.item.repository.activateTab8.unavailable":
    "第 8 个仓库标签页尚未打开。",

  "command.item.repository.activateTab9.title": "激活仓库标签页 9",
  "command.item.repository.activateTab9.description":
    "直接切换到第 9 个已打开的仓库标签页",
  "command.item.repository.activateTab9.keywords":
    "标签页, 切换, 仓库, 9, activate repository tab 9, tab, switch, repository",
  "command.item.repository.activateTab9.unavailable":
    "第 9 个仓库标签页尚未打开。",

  "command.item.view.localChanges.title": "显示本地变更",
  "command.item.view.localChanges.description": "切换到工作区变更与提交视图",
  "command.item.view.localChanges.keywords":
    "本地变更, 工作区, 状态, 暂存, 未暂存, show local changes, status, working tree, stage, unstaged, changes",
  "command.item.view.localChanges.unavailable": "请先打开一个仓库。",

  "command.item.view.commitHistory.title": "显示提交历史",
  "command.item.view.commitHistory.description": "切换到提交图与历史记录视图",
  "command.item.view.commitHistory.keywords":
    "提交历史, 提交图, 日志, 历史, show commit history, graph, log, commits, history",
  "command.item.view.commitHistory.unavailable": "请先打开一个仓库。",

  "command.item.repository.openNetworkSettings.title": "打开仓库网络设置",
  "command.item.repository.openNetworkSettings.description":
    "为当前活动仓库配置 HTTP/HTTPS 代理规则",
  "command.item.repository.openNetworkSettings.keywords":
    "代理, 网络设置, 远程, open repository network settings, proxy, network, http, https, remote",
  "command.item.repository.openNetworkSettings.unavailable": "请先打开一个仓库。",

  // Commit Graph (7)
  "command.item.graph.focusSearch.title": "聚焦提交搜索",
  "command.item.graph.focusSearch.description": "将焦点定位到提交图搜索框",
  "command.item.graph.focusSearch.keywords":
    "搜索提交, 筛选, 查找, 作者, focus commit search, find, filter, search commits, sha, author",
  "command.item.graph.focusSearch.unavailable":
    "请先切换到提交历史视图以搜索提交。",

  "command.item.graph.clearSearch.title": "清除提交搜索",
  "command.item.graph.clearSearch.description": "清空当前的提交图搜索筛选条件",
  "command.item.graph.clearSearch.keywords":
    "清除搜索, 重置筛选, clear commit search, reset filter, clear filter, search",
  "command.item.graph.clearSearch.unavailable": "当前没有可清除的提交搜索条件。",

  "command.item.graph.copyCommitOid.title": "复制选中提交的 SHA",
  "command.item.graph.copyCommitOid.description":
    "将当前选中提交的完整哈希复制到剪贴板",
  "command.item.graph.copyCommitOid.keywords":
    "复制哈希, 提交哈希, 剪贴板, copy selected commit sha, hash, oid, sha, clipboard, copy",
  "command.item.graph.copyCommitOid.unavailable": "请先在提交历史中选择一个提交。",

  "command.item.graph.openCommitDetails.title": "打开选中提交的详情",
  "command.item.graph.openCommitDetails.description":
    "聚焦当前选中提交的详情与变更文件面板",
  "command.item.graph.openCommitDetails.keywords":
    "提交详情, 查看提交, 变更文件, open selected commit details, inspect, commit detail, files, diff",
  "command.item.graph.openCommitDetails.unavailable":
    "请先在提交历史中选择一个提交。",

  "command.item.graph.cherryPickSelected.title": "Cherry-pick 选中提交…",
  "command.item.graph.cherryPickSelected.description":
    "预览并将选中的提交 Cherry-pick 到当前分支",
  "command.item.graph.cherryPickSelected.keywords":
    "拣选提交, 应用提交, cherry-pick selected commit, cherry pick, apply commit",
  "command.item.graph.cherryPickSelected.unavailable":
    "请先在提交历史中选择一个提交。",

  "command.item.graph.revertSelected.title": "Revert 选中提交…",
  "command.item.graph.revertSelected.description":
    "预览并为选中的提交创建反向 Revert 提交",
  "command.item.graph.revertSelected.keywords":
    "撤销提交, 反向提交, 回滚提交, revert selected commit, revert, undo commit, reverse commit",
  "command.item.graph.revertSelected.unavailable":
    "请先在提交历史中选择一个提交。",

  "command.item.graph.startInteractiveRebase.title": "启动交互式 Rebase…",
  "command.item.graph.startInteractiveRebase.description":
    "以选中的提交为基准，交互式编排并 Rebase 其后的提交",
  "command.item.graph.startInteractiveRebase.keywords":
    "交互式变基, 变基, 压缩提交, 改写历史, start interactive rebase, rebase, squash, reword, fixup, rewrite",
  "command.item.graph.startInteractiveRebase.unavailable":
    "请先在提交历史中选择一个基准提交。",

  // Local Changes (8)
  "command.item.changes.focusCommitMessage.title": "聚焦提交信息输入框",
  "command.item.changes.focusCommitMessage.description":
    "将键盘焦点移动到提交信息编辑框",
  "command.item.changes.focusCommitMessage.keywords":
    "提交信息, 编写提交, 摘要, focus commit message, message, summary, write commit",
  "command.item.changes.focusCommitMessage.unavailable":
    "请先切换到本地变更视图。",

  "command.item.changes.stageSelected.title": "暂存选中文件",
  "command.item.changes.stageSelected.description":
    "暂存当前选中的未暂存或未追踪文件",
  "command.item.changes.stageSelected.keywords":
    "暂存文件, 添加到暂存区, stage selected file, add, index, stage file, git add",
  "command.item.changes.stageSelected.unavailable":
    "请在本地变更中选择一个未暂存或未追踪的文件。",

  "command.item.changes.unstageSelected.title": "取消暂存选中文件",
  "command.item.changes.unstageSelected.description":
    "将当前选中的已暂存文件移出暂存区",
  "command.item.changes.unstageSelected.keywords":
    "取消暂存, 移出暂存区, unstage selected file, reset, unstage file, restore staged",
  "command.item.changes.unstageSelected.unavailable":
    "请在本地变更中选择一个已暂存的文件。",

  "command.item.changes.stageAll.title": "暂存全部变更",
  "command.item.changes.stageAll.description":
    "暂存所有未暂存和未追踪文件（自动跳过未解决冲突）",
  "command.item.changes.stageAll.keywords":
    "全部暂存, 暂存所有, stage all changes, add all, git add -A, stage everything",
  "command.item.changes.stageAll.unavailable": "没有可暂存的未暂存变更。",

  "command.item.changes.unstageAll.title": "取消暂存全部变更",
  "command.item.changes.unstageAll.description":
    "取消暂存所有已暂存文件（自动跳过未解决冲突）",
  "command.item.changes.unstageAll.keywords":
    "全部取消暂存, 取消所有暂存, unstage all changes, reset all, unstage everything",
  "command.item.changes.unstageAll.unavailable": "没有可取消暂存的已暂存变更。",

  "command.item.changes.commit.title": "提交已暂存变更",
  "command.item.changes.commit.description":
    "使用当前提交信息创建提交（或执行 Amend）",
  "command.item.changes.commit.keywords":
    "提交, 修订提交, commit staged changes, git commit, amend, submit",
  "command.item.changes.commit.unavailable":
    "请切换到本地变更并准备好暂存内容与提交信息。",

  "command.item.history.openFileHistory.title": "打开选中文件的历史",
  "command.item.history.openFileHistory.description":
    "追踪选中文件的提交历史与重命名记录",
  "command.item.history.openFileHistory.keywords":
    "文件历史, 历史记录, 重命名追踪, open selected file history, file log, follow, history, renames",
  "command.item.history.openFileHistory.unavailable":
    "请先在本地变更或提交详情中选择一个已追踪文件。",

  "command.item.history.openBlame.title": "打开选中文件的 Blame",
  "command.item.history.openBlame.description":
    "逐行查看选中文件的提交归属与作者信息",
  "command.item.history.openBlame.keywords":
    "逐行追溯, 归属, 作者, open selected file blame, annotate, blame, author, lines",
  "command.item.history.openBlame.unavailable":
    "请先在本地变更或提交详情中选择一个已追踪的文本文件。",

  // Diff (5)
  "command.item.diff.viewUnified.title": "切换为统一 Diff 视图",
  "command.item.diff.viewUnified.description": "以单栏统一布局显示文件差异",
  "command.item.diff.viewUnified.keywords":
    "统一差异, 单栏, 差异模式, switch to unified diff, inline diff, unified, diff mode",
  "command.item.diff.viewUnified.unavailable": "请先打开包含 Diff 视图的仓库。",

  "command.item.diff.viewSplit.title": "切换为并排 Diff 视图",
  "command.item.diff.viewSplit.description": "以双栏并排布局显示文件差异",
  "command.item.diff.viewSplit.keywords":
    "并排差异, 双栏, 对比视图, switch to side-by-side diff, split diff, side by side, two column, diff mode",
  "command.item.diff.viewSplit.unavailable": "请先打开包含 Diff 视图的仓库。",

  "command.item.diff.toggleViewMode.title": "切换 Diff 布局模式",
  "command.item.diff.toggleViewMode.description":
    "在统一视图与并排视图之间切换 Diff 布局",
  "command.item.diff.toggleViewMode.keywords":
    "切换差异视图, 统一, 并排, toggle diff mode, unified, split, side by side, switch diff",
  "command.item.diff.toggleViewMode.unavailable":
    "请先打开包含 Diff 视图的仓库。",

  "command.item.diff.stageSelectedLines.title": "暂存选中行",
  "command.item.diff.stageSelectedLines.description":
    "仅暂存当前工作区 Diff 中选中的变更行",
  "command.item.diff.stageSelectedLines.keywords":
    "部分暂存, 行级暂存, 代码块, 补丁, stage selected lines, partial stage, hunk, line stage, patch",
  "command.item.diff.stageSelectedLines.unavailable":
    "请先在未暂存文本 Diff 中选中一行或多行改动。",

  "command.item.diff.unstageSelectedLines.title": "取消暂存选中行",
  "command.item.diff.unstageSelectedLines.description":
    "仅取消暂存当前已暂存 Diff 中选中的变更行",
  "command.item.diff.unstageSelectedLines.keywords":
    "部分取消暂存, 行级取消暂存, 代码块, 补丁, unstage selected lines, partial unstage, hunk, line unstage, patch",
  "command.item.diff.unstageSelectedLines.unavailable":
    "请先在已暂存文本 Diff 中选中一行或多行改动。",

  // Conflict (5)
  "command.item.conflict.next.title": "下一个未解决冲突",
  "command.item.conflict.next.description":
    "跳转到合并编辑器中的下一个未解决冲突块",
  "command.item.conflict.next.keywords":
    "下一个冲突, 合并, 冲突块, 跳转, next unresolved conflict, merge, conflict block, f7, navigate",
  "command.item.conflict.next.unavailable":
    "请先在三方冲突编辑器中打开一个文本文件。",

  "command.item.conflict.previous.title": "上一个未解决冲突",
  "command.item.conflict.previous.description":
    "跳转到合并编辑器中的上一个未解决冲突块",
  "command.item.conflict.previous.keywords":
    "上一个冲突, 合并, 冲突块, 跳转, previous unresolved conflict, merge, conflict block, shift+f7, navigate",
  "command.item.conflict.previous.unavailable":
    "请先在三方冲突编辑器中打开一个文本文件。",

  "command.item.conflict.find.title": "在冲突结果中查找",
  "command.item.conflict.find.description":
    "在冲突合并结果编辑器中打开查找与替换面板",
  "command.item.conflict.find.keywords":
    "查找, 搜索, 替换, 冲突, find in conflict result, search, replace, codemirror, conflict",
  "command.item.conflict.find.unavailable":
    "请先在三方冲突编辑器中打开一个文本文件。",

  "command.item.conflict.save.title": "保存冲突合并结果",
  "command.item.conflict.save.description":
    "将合并结果写入工作区，但不标记冲突已解决",
  "command.item.conflict.save.keywords":
    "保存合并, 写入工作区, 冲突, save conflict result, save merge, write worktree, conflict",
  "command.item.conflict.save.unavailable":
    "请先在三方冲突编辑器中打开一个文本文件。",

  "command.item.conflict.saveAndResolve.title": "保存并标记冲突已解决",
  "command.item.conflict.saveAndResolve.description":
    "保存合并结果并暂存文件，将冲突标记为已解决",
  "command.item.conflict.saveAndResolve.keywords":
    "解决冲突, 标记已解决, 保存并解决, save and mark resolved, resolve conflict, stage resolved, save resolve",
  "command.item.conflict.saveAndResolve.unavailable":
    "请先在三方冲突编辑器中打开一个文本文件。",

  // Repository Management (8)
  "command.item.repo.openWorktrees.title": "打开工作树管理",
  "command.item.repo.openWorktrees.description":
    "展开并聚焦侧边栏的 Worktrees 工作树分区",
  "command.item.repo.openWorktrees.keywords":
    "工作树, 关联工作树, 侧边栏, open worktree management, worktree, linked worktree, sidebar",
  "command.item.repo.openWorktrees.unavailable": "请先打开一个仓库。",

  "command.item.repo.openSubmodules.title": "打开子模块管理",
  "command.item.repo.openSubmodules.description":
    "展开并聚焦侧边栏的 Submodules 子模块分区",
  "command.item.repo.openSubmodules.keywords":
    "子模块, 侧边栏, open submodule management, submodule, gitlink, sidebar",
  "command.item.repo.openSubmodules.unavailable": "请先打开一个非裸仓库。",

  "command.item.repo.openLfsManagement.title": "打开 Git LFS 管理",
  "command.item.repo.openLfsManagement.description":
    "打开当前活动仓库的 Git LFS 管理器弹窗",
  "command.item.repo.openLfsManagement.keywords":
    "大文件, 指针, open git lfs management, lfs, large file, git-lfs, pointer",
  "command.item.repo.openLfsManagement.unavailable": "请先打开一个仓库。",

  "command.item.repo.createBranch.title": "创建分支…",
  "command.item.repo.createBranch.description":
    "从 HEAD 或选中提交打开创建分支弹窗",
  "command.item.repo.createBranch.keywords":
    "新建分支, 分支, create branch, new branch, checkout -b, branch dialog",
  "command.item.repo.createBranch.unavailable":
    "请先打开一个至少包含一次提交的仓库。",

  "command.item.repo.saveStash.title": "保存 Stash…",
  "command.item.repo.saveStash.description":
    "为当前工作区打开保存 Stash 弹窗",
  "command.item.repo.saveStash.keywords":
    "储藏, 暂存工作区, 保存改动, save stash, stash, shelve, save changes",
  "command.item.repo.saveStash.unavailable":
    "请先打开一个至少包含一次提交的非裸仓库。",

  "command.item.repo.openFetchDialog.title": "从远程获取 (Fetch)…",
  "command.item.repo.openFetchDialog.description":
    "打开 Fetch 弹窗以更新远程跟踪引用",
  "command.item.repo.openFetchDialog.keywords":
    "获取, 拉取引用, 远程, 同步, fetch from remote, remote, sync, download, fetch",
  "command.item.repo.openFetchDialog.unavailable":
    "请先为当前仓库添加一个远程仓库。",

  "command.item.repo.openPullDialog.title": "从远程拉取 (Pull)…",
  "command.item.repo.openPullDialog.description":
    "为当前本地分支打开快进 Pull 弹窗",
  "command.item.repo.openPullDialog.keywords":
    "拉取, 更新分支, 远程, 同步, pull from remote, remote, sync, pull, update branch",
  "command.item.repo.openPullDialog.unavailable":
    "请先切换到已配置远程仓库的本地分支。",

  "command.item.repo.openPushDialog.title": "推送到远程 (Push)…",
  "command.item.repo.openPushDialog.description":
    "打开 Push 弹窗以推送当前分支的提交",
  "command.item.repo.openPushDialog.keywords":
    "推送, 发布提交, 远程, 同步, push to remote, remote, sync, push, publish",
  "command.item.repo.openPushDialog.unavailable":
    "请先切换到已配置远程仓库的本地分支。",
};
