import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'dart:io';

import 'project_dialog.dart';
import 'pupu_channel_binding.dart';
import 'pupu_icon.dart';
import 'update_row.dart';
import 'model_section.dart';
import 'remote_settings.dart';
import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';

class PupuSettings extends StatelessWidget {
  const PupuSettings({
    super.key,
    required this.displayMode,
    required this.onDisplayMode,
    this.dockIcon = true,
    this.onDockIcon,
    this.showReasoning = false,
    this.onShowReasoning,
    this.themeMode = 'system',
    this.locale = 'system',
    this.onLocale,
    this.notifications = true,
    this.onNotifications,
    this.onThemeMode,
    this.closeAction = '',
    this.onCloseAction,
    required this.shortcut,
    required this.longPress,
    required this.onShortcut,
    required this.onLongPress,
    required this.onAction,
    required this.onKeyboardSettings,
    // Attachment management lives here rather than in the conversation list: the list is for
    // choosing a conversation, and the user asked for one place to manage attachments.
    this.onClearAttachments,
    // 项目：一条普通会话多一层身份（绑定目录 + 一句职责），主会话以后可以往它里面派活。
    this.projectSession,
    this.projectSessions = const [],
    this.onOpenProject,
    this.onSetProject,
    this.onClearProject,
    this.onPickProjectFolder,
    this.scrollStorageKey,
    this.folderSectionKey,
    this.commandSectionKey,
    this.operationSectionKey,
    this.connectionSectionKey,
    this.expandAdvanced = false,
    required this.folders,
    required this.foldersBusy,
    required this.foldersError,
    required this.onReloadFolders,
    required this.onAddFolders,
    required this.onRemoveFolder,
    this.trustedCommandFolders = const [],
    this.onRevokeCommandTrust,
    this.trustedOperations = const [],
    this.onRevokeOperationTrust,
    // 渠道（企业微信/飞书）绑定：只在设置页展示，不参与对话流程。
    this.channelStatus,
    this.channelBusy = false,
    this.channelError,
    this.onChannelConnect,
    this.onChannelDisconnect,
    this.onChannelRefresh,
    // 屏幕操作权限：macOS 的辅助功能不在应用里管，
    // 但我们至少能替用户把系统授权框弹出来，而不是让他去列表里翻。
    this.onRequestScreenPermission,
    // The model list is optional so the layout tests can build this page without a backend.
    this.harness,
  });
  final CompanionHarness? harness;
  final Map<String, dynamic>? channelStatus;
  final bool channelBusy;
  final String? channelError;
  final Future<void> Function(String botId, String secret)? onChannelConnect;
  final ValueChanged<bool>? onChannelDisconnect;
  final VoidCallback? onChannelRefresh;
  final VoidCallback? onRequestScreenPermission;
  final List<Map<String, dynamic>> trustedOperations;
  final ValueChanged<String>? onRevokeOperationTrust;
  final Key? scrollStorageKey;
  final Key? folderSectionKey, commandSectionKey, operationSectionKey, connectionSectionKey;

  /// 从能力中心「管理权限」跳过来时，先把权限那一块展开，
  /// 否则跳到一个收起的标题上，等于什么都没发生。
  final bool expandAdvanced;
  final List<String> trustedCommandFolders;
  final ValueChanged<String>? onRevokeCommandTrust;
  final List<String> folders;
  final bool foldersBusy;
  final String? foldersError;
  final VoidCallback onReloadFolders, onAddFolders;
  final ValueChanged<String> onRemoveFolder;
  final String displayMode;
  final ValueChanged<String> onDisplayMode;
  final bool dockIcon;

  /// 是否显示模型的思考链。只影响显示，不影响回答本身。
  final bool showReasoning;

  /// 界面语言：`system` 跟随系统，其余是指定语言。
  /// 和 themeMode 一样用字符串：这个值要原样存进 ui-prefs.json。
  final String locale;
  final ValueChanged<String>? onLocale;

  /// 有新消息时要不要发系统通知。
  final bool notifications;
  final ValueChanged<bool>? onNotifications;

  /// 外观：'system' 跟随系统 / 'light' 浅色 / 'dark' 深色。
  ///
  /// 用字符串而不是 ThemeMode：这个值要原样存进 ui-prefs.json，
  /// 中间转一道枚举再转回来，只会多一处可以写错的地方。
  final String themeMode;
  final ValueChanged<String>? onThemeMode;
  final ValueChanged<bool>? onShowReasoning;

  /// Null only in widget previews and tests that build this page without the Mac shell, where the
  /// switch has nothing to talk to and is therefore shown disabled rather than faked.
  final ValueChanged<bool>? onDockIcon;

  /// 左上角 X 的去处：'' 每次问 / 'collapse' 收起 / 'close' 只留 Dock 图标。
  final String closeAction;
  final ValueChanged<String>? onCloseAction;
  final String shortcut;
  final bool longPress;
  final ValueChanged<String> onShortcut;
  final ValueChanged<bool> onLongPress;
  final ValueChanged<String> onAction;
  final VoidCallback onKeyboardSettings;
  final VoidCallback? onClearAttachments;

  /// 当前窗口那条会话。非项目时显示「设为项目」，是项目时显示它绑定的目录与职责。
  final CompanionSession? projectSession;

  /// 所有已经有项目身份的会话。设项目不必先把那一条打开：这里能直接跳过去。
  final List<CompanionSession> projectSessions;
  final void Function(CompanionSession session)? onOpenProject;
  final Future<void> Function({
    required String root,
    required String brief,
    required String icon,
  })?
  onSetProject;
  final VoidCallback? onClearProject;
  final Future<String?> Function()? onPickProjectFolder;
  static const shortcuts = {
    'control': 'Control',
    'option': 'Option',
    'controlOption': 'Control + Option',
    'controlShift': 'Control + Shift',
    'commandOption': 'Command + Option',
    'off': '关闭快捷键',
  };
  /// 远程连接面板自成一个对话框。
  ///
  /// 它是按整页宽度写的（开关、地址、配对码、设备列表、高级设置），
  /// 直接塞进设置页那 720 宽的栏里会横向溢出。给足宽度就好了。
  /// 总控页由本机 harness 提供，只跑在 127.0.0.1 上。用户在 Mac 上打开，默认用 Safari。
  Future<void> _openHub() async {
    const url = 'http://127.0.0.1:39431/hub';
    try {
      await Process.start('open', ['-a', 'Safari', url]);
    } catch (_) {
      // 打不开浏览器就只能靠用户自己粘地址，不弹窗打断。
    }
  }

  Future<void> _openRemote(BuildContext context) => showDialog<void>(
        context: context,
        builder: (dialogContext) => Dialog(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 560, maxHeight: 620),
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(20, 18, 20, 22),
              child: RemoteSettings(harness: harness!),
            ),
          ),
        ),
      );

  @override
  Widget build(BuildContext context) => Material(
    color: Colors.transparent,
    child: SingleChildScrollView(
      key: scrollStorageKey,
      padding: const EdgeInsets.only(bottom: 16),
      child: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              PupuPageHeader(
                title: tr("设置"),
                subtitle: tr("把 Pupu 调整成你习惯的样子。"),
              ),
              // 手动检查更新：和下面那些行同一个样子，不另造控件。
              // 留在顶部：用户是来找“我这是不是最新”的，把它沉到底部
              // 等于让他先滚过整页设置。
              _section([const UpdateRow()], compact: true),
              _GroupLabel(tr("外观与显示")),
              _SettingsGroup([
                _SettingRow(
                  label: tr("显示模式"),
                  control: SegmentedButton<String>(
                    segments: [
                      ButtonSegment(
                        value: 'desktop',
                        label: Text(tr("桌面宠物")),
                      ),
                      ButtonSegment(
                        value: 'island',
                        label: Text(tr("灵动岛")),
                      ),
                    ],
                    selected: {displayMode},
                    showSelectedIcon: false,
                    style: ButtonStyle(
                      visualDensity: VisualDensity.compact,
                      textStyle: WidgetStatePropertyAll(PupuType.hint(context)),
                    ),
                    onSelectionChanged: (value) => onDisplayMode(value.first),
                  ),
                  detail: tr("灵动岛常驻屏幕顶部，点击展开聊天。"),
                ),
                _SettingRow(
                  label: tr("语言"),
                  control: PupuSelect<String>(
                    icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
                    value: locale,
                    items: [
                      DropdownMenuItem(
                        value: 'system',
                        child: Text(tr("跟随系统")),
                      ),
                      // 语言名用各自的语言写：找不到自己语言的人，多半也认不出
                      // 用当前界面语言写的语言名。
                      const DropdownMenuItem(
                        value: 'zh-Hans',
                        child: Text('简体中文'),
                      ),
                      const DropdownMenuItem(
                        value: 'zh-Hant',
                        child: Text('繁體中文'),
                      ),
                      const DropdownMenuItem(value: 'en', child: Text('English')),
                      const DropdownMenuItem(
                        value: 'es',
                        child: Text('Español'),
                      ),
                      const DropdownMenuItem(
                        value: 'pt',
                        child: Text('Português'),
                      ),
                      const DropdownMenuItem(value: 'ja', child: Text('日本語')),
                      const DropdownMenuItem(value: 'ko', child: Text('한국어')),
                    ],
                    onChanged: (value) {
                      if (value != null) onLocale?.call(value);
                    },
                  ),
                  detail: tr("界面文字用哪种语言。它对模型回答的语言没有影响。"),
                ),
                _SettingRow(
                  label: tr("外观"),
                  control: PupuSelect<String>(
                    icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
                    value: themeMode,
                    items: [
                      DropdownMenuItem(
                        value: 'system',
                        child: Text(tr("跟随系统")),
                      ),
                      DropdownMenuItem(
                        value: 'light',
                        child: Text(tr("浅色")),
                      ),
                      DropdownMenuItem(value: 'dark', child: Text(tr("深色"))),
                    ],
                    onChanged: (value) {
                      if (value != null) onThemeMode?.call(value);
                    },
                  ),
                  detail: tr("跟随系统时，pupu 会跟着 macOS 的外观自动切换。"),
                ),
                _SettingToggle(
                  label: tr("显示 Dock 图标"),
                  value: dockIcon,
                  onChanged: onDockIcon,
                  detail: tr("关掉后 Pupu 只保留窗口，不再占用 Dock。"),
                ),
                // 思考过程：只有模型真的会思考时才有东西可显示，
                // 所以这个开关不保证打开就有内容，文案要说清。
                _SettingToggle(
                  label: tr("显示思考过程"),
                  value: showReasoning,
                  onChanged: onShowReasoning,
                  detail: tr("打开后，模型如果先想再说，答案上方会出现一段可展开的推理过程。"),
                ),
                _SettingRow(
                  label: tr("关闭按钮"),
                  control: PupuSelect<String>(
                    icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
                    value: closeAction,
                    items: [
                      DropdownMenuItem(value: '', child: Text(tr("每次询问"))),
                      DropdownMenuItem(
                        value: 'collapse',
                        child: Text(tr("收起")),
                      ),
                      DropdownMenuItem(value: 'close', child: Text(tr("关闭"))),
                    ],
                    onChanged: (value) {
                      if (value != null) onCloseAction?.call(value);
                    },
                  ),
                  detail: tr("收起：回到灵动岛或桌面上的宠物。关闭：只留一个 Dock 图标，点它再打开。"),
                ),
              ]),
              // 通知放在显示之后、语音之前：它和上面那些一样是“多久改一次”
              // 的低频项，但比语音常用得多——用户会因为开会把它关掉。
              _GroupLabel(tr("通知")),
              _SettingsGroup([
                _SettingRow(
                  label: tr("新消息提醒"),
                  control: Switch(
                    value: notifications,
                    onChanged: onNotifications == null
                        ? null
                        : (value) => onNotifications?.call(value),
                  ),
                  detail: tr("有新回复时弹 macOS 通知。关掉只剩 Dock 上的数字。"),
                ),
              ]),
              // 语音从“陪伴方式”里拆出来：它一年改一次，而上面那些是
              // 常用的显示选项，混在一组里会把常用的推到很远。
              _GroupLabel(tr("语音输入")),
              _SettingsGroup([
                _SettingRow(
                  label: tr("长按快捷键"),
                  control: PupuSelect<String>(
                    icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
                    value: shortcut,
                    items: shortcuts.entries
                        .map(
                          (e) => DropdownMenuItem(
                            value: e.key,
                            child: Text(tr(e.value)),
                          ),
                        )
                        .toList(),
                    onChanged: (value) {
                      if (value != null) onShortcut(value);
                    },
                  ),
                  detail: tr("按住说话，松开结束。使用 Apple 系统离线识别，文字留在输入框，检查后再发送。"),
                ),
                _SettingToggle(
                  label: tr("长按 Pupu 使用语音输入"),
                  value: longPress,
                  onChanged: onLongPress,
                ),
                _SettingRow(
                  label: tr("语音识别权限"),
                  control: TextButton(
                    onPressed: onKeyboardSettings,
                    child: Text(tr("打开设置")),
                  ),
                  detail: tr("首次使用需要在系统里允许 pupu 使用语音识别。"),
                ),
              ]),
              // 模型只有这一个入口：已有的列表，末尾接“连接新模型”。
              // 以前上面还有一个“设置模型”导航行，两处都叫模型，
              // 用户得先分清“哪个是新的、哪个是已有的”才能点对。
              _GroupLabel(tr("模型")),
              if (harness != null)
                PupuPanel(
                  // 零内边距：每一行自己带 16，面板只负责背景和那条外框。
                  padding: EdgeInsets.zero,
                  margin: const EdgeInsets.only(bottom: 16),
                  child: ModelSection(
                    harness: harness!,
                    onAdd: () => onAction('设置模型'),
                  ),
                )
              else
                _section([
                  PupuNavigationTile(
                    leading: const PupuIcon(PupuSymbol.settings, size: 17),
                    title: Text(tr("设置模型"), style: PupuType.label(context)),
                    trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                    onTap: () => onAction('设置模型'),
                  ),
                ], compact: true),
              // 能力单独一块，不和连接混在一起：
              // 「pupu 能做什么」和「还能从哪里找到 pupu」是两个问题，
              // 放在同一个标题下，用户找能力时得先读一遍连接。
              _GroupLabel(tr("能力")),
              if (harness != null)
                _SettingsGroup([
                  PupuNavigationTile(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    leading: const PupuIcon(PupuSymbol.grid, size: 17),
                    title: Text(tr("能力中心"), style: PupuType.label(context)),
                    subtitle: Text(
                      tr("第三方工具、技能、插件都从这里开关。"),
                      style: PupuType.caption(context),
                    ),
                    trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                    onTap: () => onAction('能力中心'),
                  ),
                ])
              else
                _SettingsGroup([
                  PupuNavigationTile(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    leading: const PupuIcon(PupuSymbol.grid, size: 17),
                    title: Text(tr("能力中心"), style: PupuType.label(context)),
                    trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                    onTap: () => onAction('能力中心'),
                  ),
                ]),
              KeyedSubtree(
                key: connectionSectionKey,
                child: _GroupLabel(tr("连接")),
              ),
              // 从别处打开 pupu 的几条路：网页（手机/平板/别的电脑）和总控页。
              if (harness != null)
                _SettingsGroup([
                  PupuNavigationTile(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    leading: const PupuIcon(PupuSymbol.phone, size: 17),
                    title: Text(
                      tr("用网页继续聊天"),
                      style: PupuType.label(context),
                    ),
                    subtitle: Text(
                      tr("用浏览器打开这台 Mac 上的 Pupu，手机、平板、电脑都行。"),
                      style: PupuType.caption(context),
                    ),
                    trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                    onTap: () => _openRemote(context),
                  ),
                  PupuNavigationTile(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    leading: const PupuIcon(PupuSymbol.globe, size: 17),
                    title: Text(
                      tr("Pupu 总控"),
                      style: PupuType.label(context),
                    ),
                    subtitle: Text(
                      tr("在一页里看所有机器的连接状态，点一台就进对话。"),
                      style: PupuType.caption(context),
                    ),
                    trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                    onTap: _openHub,
                  ),
                ])
              else
                _SettingsGroup([
                  PupuNavigationTile(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    leading: const PupuIcon(PupuSymbol.phone, size: 17),
                    title: Text(tr("网页连接"), style: PupuType.label(context)),
                    trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                    onTap: () => onAction('手机远程连接'),
                  ),
                ]),
              // 企业微信以前裸挂在“随身连接”下面，看着像一种连接方式。
              // 它其实是推送渠道：提醒、结果往哪里发，是另一个问题。
              _GroupLabel(tr("推送渠道")),
              _section([
                WecomBinding(
                  status: channelStatus,
                  busy: channelBusy,
                  error: channelError,
                  onConnect: onChannelConnect,
                  onDisconnect: onChannelDisconnect,
                  onRefresh: onChannelRefresh,
                ),
              ]),
              _CollapsibleGroup(
                label: tr("权限与数据"),
                summary: tr("文件夹、命令权限、项目、附件"),
                initiallyOpen: expandAdvanced,
                children: [
                  _section([
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            tr("屏幕操作"),
                            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                          ),
                        ),
                        TextButton(
                          onPressed: onRequestScreenPermission,
                          child: Text(tr("去授权"), style: PupuType.hint(context)),
                        ),
                      ],
                    ),
                    Text(
                      // 说清楚“为什么”和“什么时候用”：用户拒绝的往往不是权限，
                      // 而是不知道它拿来干什么。
                      tr("读屏幕上的按钮和文字、替你点按，需要系统的辅助功能权限。只在你要它操作电脑时才会用到；授权与否、什么时候收回，都由你在系统设置里决定。"),
                      style: PupuType.hint(context),
                    ),
                  ]),
                  _section([
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            tr("已授权文件夹"),
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        TextButton.icon(
                          onPressed: foldersBusy ? null : onAddFolders,
                          icon: const PupuIcon(PupuSymbol.plus, size: 16),
                          label: Text(tr("添加"), style: PupuType.hint(context)),
                        ),
                      ],
                    ),
                    Text(
                      tr("移除只取消访问权限，不会删除文件。"),
                      style: PupuType.hint(context),
                    ),
                    if (foldersBusy)
                      const Padding(
                        padding: EdgeInsets.symmetric(vertical: 12),
                        child: LinearProgressIndicator(minHeight: 2),
                      ),
                    if (!foldersBusy && folders.isEmpty && foldersError == null)
                      Padding(
                        padding: EdgeInsets.symmetric(vertical: 14),
                        child: Text(
                          tr("还没有授权文件夹"),
                          style: PupuType.hint(context),
                        ),
                      ),
                    for (final path in folders)
                      Padding(
                        padding: const EdgeInsets.only(top: 10),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.center,
                          children: [
                            const PupuIcon(PupuSymbol.folder, size: 17),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    path
                                            .split('/')
                                            .where((part) => part.isNotEmpty)
                                            .lastOrNull ??
                                        path,
                                    style: PupuType.label(context),
                                  ),
                                  const SizedBox(height: 3),
                                  Text(
                                    path,
                                    style: TextStyle(
                                      fontSize: 11,
                                      height: 1.4,
                                      color: PupuColors.of(context).muted,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                            IconButton(
                              tooltip: tr("移除授权：{0}", [path]),
                              onPressed: foldersBusy
                                  ? null
                                  : () => onRemoveFolder(path),
                              icon: const PupuIcon(PupuSymbol.trash, size: 16),
                            ),
                          ],
                        ),
                      ),
                    if (foldersError != null)
                      PupuHint(
                        foldersError!,
                        tone: PupuTone.error,
                        onRetry: foldersBusy ? null : onReloadFolders,
                      ),
                  ], anchor: folderSectionKey),
                  _section([
                    Text(tr("沙箱内命令"), style: PupuType.section(context)),
                    const SizedBox(height: 8),
                    Text(
                      tr("允许的文件夹内可直接运行沙箱命令；沙箱外操作单独确认。"),
                      style: PupuType.hint(context),
                    ),
                    if (trustedCommandFolders.isEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 10),
                        child: Text(
                          tr("沙箱内命令尚未设置始终允许"),
                          style: PupuType.hint(context),
                        ),
                      ),
                    for (final path in trustedCommandFolders)
                      ListTile(
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        title: Text(
                          path.split('/').last,
                          style: const TextStyle(fontSize: 12),
                        ),
                        subtitle: Text(
                          path,
                          style: const TextStyle(fontSize: 10),
                        ),
                        trailing: TextButton(
                          onPressed: onRevokeCommandTrust == null
                              ? null
                              : () => onRevokeCommandTrust!(path),
                          child: Text(tr("撤销"), style: PupuType.hint(context)),
                        ),
                      ),
                  ], anchor: commandSectionKey),
                  _section([
                    Text(tr("始终允许的操作"), style: PupuType.section(context)),
                    const SizedBox(height: 8),
                    Text(
                      tr("Mac 与网页共用。点开查看完整范围或撤销；撤销后，下次操作重新确认。"),
                      style: PupuType.hint(context),
                    ),
                    if (trustedOperations.isEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 10),
                        child: Text(
                          tr("尚未始终允许任何操作"),
                          style: PupuType.hint(context),
                        ),
                      ),
                    if (trustedOperations.isNotEmpty)
                      _OperationGrants(
                        items: trustedOperations,
                        onRevoke: onRevokeOperationTrust,
                      ),
                  ], anchor: operationSectionKey),
                  _section([
                    Text(tr("项目"), style: PupuType.section(context)),
                    const SizedBox(height: 8),
                    Text(
                      tr("项目就是一条普通对话，多一层身份：绑一个目录、写一句职责，以后主会话可以把活派给它做。历史不会被挪动。"),
                      style: PupuType.hint(context),
                    ),
                    const SizedBox(height: 6),
                    if (projectSession == null)
                      Text(tr("先打开一个会话，再来设置项目。"), style: PupuType.hint(context))
                    else if (projectSession!.kind == 'project') ...[
                      Row(
                        children: [
                          PupuIcon(
                            projectSymbol(projectSession!.projectIcon),
                            size: 15,
                            color: PupuColors.of(context).secondary,
                          ),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              tr("当前项目：{0}", [projectSession!.title]),
                              style: PupuType.hint(context),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(
                        projectSession!.projectRoot.isEmpty
                            ? tr("目录：未绑定（派活时沿用全局授权）")
                            : tr("目录：{0}", [projectSession!.projectRoot]),
                        style: PupuType.hint(context),
                      ),
                      if (projectSession!.projectBrief.isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text(
                          tr("职责：{0}", [projectSession!.projectBrief]),
                          style: PupuType.hint(context),
                        ),
                      ],
                      const SizedBox(height: 6),
                      Wrap(
                        spacing: 8,
                        children: [
                          TextButton(
                            onPressed: () =>
                                _editProject(context, projectSession!),
                            child: Text(
                              tr("修改项目"),
                              style: PupuType.hint(context),
                            ),
                          ),
                          if (onClearProject != null)
                            TextButton(
                              onPressed: onClearProject,
                              child: Text(
                                tr("取消项目"),
                                style: PupuType.hint(context),
                              ),
                            ),
                        ],
                      ),
                    ] else if (projectSession!.isDefault)
                      // 主会话是派活的那一方：它能派活，就不能同时接活。
                      Text(
                        tr("主会话不参与项目：它负责派活，不接活。"),
                        style: PupuType.hint(context),
                      )
                    else
                      TextButton(
                        onPressed: () => _editProject(context, projectSession!),
                        child: Text(
                          tr("把这个会话设为项目"),
                          style: PupuType.hint(context),
                        ),
                      ),
                    // 项目不止一个：列出来，点一行就跳过去，不用先在侧栏里找它。
                    if (projectSessions.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      Text(tr("已有项目"), style: PupuType.hint(context)),
                      const SizedBox(height: 4),
                      for (final project in projectSessions)
                        PupuNavigationTile(
                          selected: project.id == projectSession?.id,
                          leading: PupuIcon(
                            projectSymbol(project.projectIcon),
                            size: 15,
                          ),
                          title: Text(
                            project.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontSize: 13),
                          ),
                          subtitle: project.projectBrief.isEmpty
                              ? null
                              : Text(
                                  project.projectBrief,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: PupuType.caption(context),
                                ),
                          trailing: const PupuIcon(
                            PupuSymbol.chevronRight,
                            size: 14,
                          ),
                          onTap: onOpenProject == null
                              ? null
                              : () => onOpenProject!(project),
                        ),
                    ],
                  ]),
                  _section([
                    Text(tr("附件"), style: PupuType.section(context)),
                    const SizedBox(height: 8),
                    Text(
                      tr(
                        "清除只删图片本身：这个会话里的图片会清空，文字和聊天记录都留着，清了无法恢复。删除会话只是从列表隐藏，图片不会消失。",
                      ),
                      style: PupuType.hint(context),
                    ),
                    const SizedBox(height: 6),
                    if (onClearAttachments != null)
                      TextButton(
                        onPressed: onClearAttachments,
                        child: Text(
                          tr("清除本会话的图片"),
                          style: PupuType.hint(context),
                        ),
                      ),
                  ]),
                ],
              ),
              // 最底部一行小字：跑的是哪一版，一眼能对。放在折叠组外面，
              // 不然要先展开「权限与数据」才看得见。
              const _VersionFooter(),
            ],
          ),
        ),
      ),
    ),
  );

  /// 编辑项目：图标、目录与职责。目录能选就选，选不了也能手写（比如挂在外置盘上的路径）。
  Future<void> _editProject(
    BuildContext context,
    CompanionSession session,
  ) async {
    final result = await showDialog<(String, String, String)>(
      context: context,
      builder: (context) => ProjectDialog(
        title: tr("项目：{0}", [session.title]),
        root: session.projectRoot,
        brief: session.projectBrief,
        icon: session.projectIcon,
        onPick: onPickProjectFolder,
      ),
    );
    if (result == null || onSetProject == null) return;
    await onSetProject!(root: result.$1, brief: result.$2, icon: result.$3);
  }

  Widget _section(List<Widget> children, {bool compact = false, Key? anchor}) =>
      PupuPanel(
        key: anchor,
        padding: EdgeInsets.all(compact ? 4 : 16),
        // 16 而不是 12：和 _SettingsGroup 的组间距对齐。
        // 两种间距混用，页面上的留白就会时紧时松。
        margin: const EdgeInsets.only(bottom: 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: children,
        ),
      );
}

/// 一个设置组：一个面板装下整组，行与行之间一条细线，不再每行一个框。
///
/// 以前每项各自一个描边圆角面板，里面再套圆角的开关和下拉，一屏十几个
/// 圆角矩形互相嵌套。组内分线之后，圆角只出现在两个层级：组和控件。
class _SettingsGroup extends StatelessWidget {
  const _SettingsGroup(this.children);
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    final rows = <Widget>[];
    for (var i = 0; i < children.length; i++) {
      if (i > 0) {
        // 分隔线缩进 16，和文字左边缘对齐；不然线比字还靠左，像多了一条边。
        rows.add(
          Divider(
            height: 1,
            thickness: 1,
            indent: 16,
            endIndent: 16,
            color: colors.border,
          ),
        );
      }
      rows.add(children[i]);
    }
    return PupuPanel(
      padding: EdgeInsets.zero,
      margin: const EdgeInsets.only(bottom: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: rows,
      ),
    );
  }
}

/// 一行设置：标签在左、控件在右，一行一件事。
///
/// 以前是“标签一行 + 控件一行”，高度翻倍，一屏只能放四五项。
class _SettingRow extends StatelessWidget {
  const _SettingRow({
    required this.label,
    required this.control,
    this.detail,
  });

  final String label;
  final Widget control;
  final String? detail;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  label,
                  style: PupuType.label(context),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
              const SizedBox(width: 12),
              // 控件按内容取宽，但不要宽到把标签挤没：
              // 下拉是 isExpanded 的，不卡宽度会直接撑满整行。
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 180),
                child: control,
              ),
            ],
          ),
          if (detail != null) ...[
            const SizedBox(height: 2),
            Text(detail!, style: PupuType.caption(context)),
          ],
        ],
      ),
    );
  }
}

/// 一个开关小行：整行可点，不只能点那个小拔杆。
class _SettingToggle extends StatelessWidget {
  const _SettingToggle({
    required this.label,
    required this.value,
    this.onChanged,
    this.detail,
  });

  final String label;
  final bool value;
  final ValueChanged<bool>? onChanged;
  final String? detail;

  @override
  Widget build(BuildContext context) => InkWell(
    // 点标签和点拔杆都算数。拔杆自己也会消费手势，两边不会双触发。
    onTap: onChanged == null ? null : () => onChanged!(!value),
    child: _SettingRow(
      label: label,
      control: Switch(value: value, onChanged: onChanged),
      detail: detail,
    ),
  );
}

/// 组标题。和面板内容同一条左边线（16），而不是缩在 2。
class _GroupLabel extends StatelessWidget {
  const _GroupLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 16, top: 8, bottom: 8),
    child: Text(
      text,
      style: PupuType.caption(context).copyWith(
        fontWeight: FontWeight.w600,
        letterSpacing: 0.3,
      ),
    ),
  );
}

class _OperationGrants extends StatefulWidget {
  const _OperationGrants({required this.items, this.onRevoke});
  final List<Map<String, dynamic>> items;
  final ValueChanged<String>? onRevoke;
  @override
  State<_OperationGrants> createState() => _OperationGrantsState();
}

class _OperationGrantsState extends State<_OperationGrants> {
  bool _expanded = false;
  Future<void> _details(Map<String, dynamic> item) async {
    await showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(item['label'] as String? ?? tr("已允许的操作")),
        content: SizedBox(
          width: 480,
          child: SingleChildScrollView(
            child: SelectableText(
              item['scope'] as String? ?? '',
              style: PupuType.body(context),
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: Text(tr("返回")),
          ),
          TextButton(
            onPressed: widget.onRevoke == null
                ? null
                : () {
                    Navigator.pop(context);
                    widget.onRevoke!(item['id'] as String);
                  },
            child: Text(tr("取消始终允许")),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final item in (_expanded ? widget.items : widget.items.take(5)))
        PupuNavigationTile(
          leading: const PupuIcon(PupuSymbol.check, size: 15),
          title: Text(
            item['label'] as String? ?? tr("已允许的操作"),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: PupuType.label(context),
          ),
          subtitle: Text(
            (item['scope'] as String? ?? '').split('\n').first,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: PupuType.caption(context),
          ),
          trailing: const PupuIcon(PupuSymbol.chevronRight, size: 14),
          onTap: () => _details(item),
        ),
      if (widget.items.length > 5)
        Align(
          alignment: Alignment.centerLeft,
          child: TextButton(
            onPressed: () => setState(() => _expanded = !_expanded),
            child: Text(
              _expanded
                  ? tr("收起授权列表")
                  : tr("查看全部 {0} 项授权", [widget.items.length]),
            ),
          ),
        ),
    ],
  );
}

/// 平时不动的配置收在这里，默认收起：一屏看到的都是常改的那几项。
/// 收起时标题旁给一句摘要，不用点开也知道里面有什么。
class _CollapsibleGroup extends StatefulWidget {
  const _CollapsibleGroup({
    required this.label,
    required this.summary,
    required this.children,
    this.initiallyOpen = false,
  });

  final String label;
  final String summary;
  final List<Widget> children;
  final bool initiallyOpen;

  @override
  State<_CollapsibleGroup> createState() => _CollapsibleGroupState();
}

class _CollapsibleGroupState extends State<_CollapsibleGroup> {
  late bool _open = widget.initiallyOpen;

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    final style = PupuType.caption(context)
        .copyWith(fontWeight: FontWeight.w600, letterSpacing: 0.3);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.only(left: 2, top: 8, bottom: 10),
          child: InkWell(
            borderRadius: BorderRadius.circular(6),
            onTap: () => setState(() => _open = !_open),
            child: Row(
              children: [
                Text(widget.label, style: style),
                if (!_open) ...[
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      widget.summary,
                      style: style.copyWith(
                        fontWeight: FontWeight.w400,
                        color: colors.muted,
                      ),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ] else
                  const Spacer(),
                AnimatedRotation(
                  turns: _open ? 0.5 : 0,
                  duration: const Duration(milliseconds: 150),
                  child: PupuIcon(
                    PupuSymbol.chevronDown,
                    size: 16,
                    color: colors.muted,
                  ),
                ),
              ],
            ),
          ),
        ),
        if (_open) ...widget.children,
      ],
    );
  }
}

/// 设置页最底部的版本号。读不到就不占位，不让它把布局摸下来。
class _VersionFooter extends StatefulWidget {
  const _VersionFooter();

  @override
  State<_VersionFooter> createState() => _VersionFooterState();
}

class _VersionFooterState extends State<_VersionFooter> {
  String _label = '';

  @override
  void initState() {
    super.initState();
    PackageInfo.fromPlatform().then((info) {
      if (!mounted) return;
      final build = info.buildNumber.isEmpty ? '' : ' (${info.buildNumber})';
      setState(() => _label = '${info.version}$build');
    }).catchError((_) {
      // 版本号读不到不是错误，静静不显示。
      return null;
    });
  }

  @override
  Widget build(BuildContext context) {
    if (_label.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 4, bottom: 20),
      child: Center(
        child: SelectableText(_label, style: PupuType.caption(context)),
      ),
    );
  }
}
