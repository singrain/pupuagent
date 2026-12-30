import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'dart:io';

import 'project_dialog.dart';
import 'pupu_channel_binding.dart';
import 'weixin_binding.dart';
import 'portable_backup.dart';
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
    // Project: an ordinary session plus a folder and a one-line role, so the main session can delegate to it.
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
    // Channel (WeCom/Feishu) bindings: shown in settings only, not part of chat.
    this.channelStatus,
    this.channelBusy = false,
    this.channelError,
    this.onWeixin,
    this.onChannelConnect,
    this.onChannelDisconnect,
    this.onChannelRefresh,
    // Screen control permission: macOS Accessibility lives in System Settings, but
    // we can at least open the prompt for the user.
    this.onRequestScreenPermission,
    // The model list is optional so the layout tests can build this page without a backend.
    this.harness,
  });
  final CompanionHarness? harness;
  final Map<String, dynamic>? channelStatus;
  final bool channelBusy;
  final WeixinAction? onWeixin;
  final String? channelError;
  final Future<void> Function(String botId, String secret)? onChannelConnect;
  final ValueChanged<bool>? onChannelDisconnect;
  final VoidCallback? onChannelRefresh;
  final VoidCallback? onRequestScreenPermission;
  final List<Map<String, dynamic>> trustedOperations;
  final ValueChanged<String>? onRevokeOperationTrust;
  final Key? scrollStorageKey;
  final Key? folderSectionKey, commandSectionKey, operationSectionKey, connectionSectionKey;

  /// Arriving from Ability Center manage permissions: expand that section first —
  /// landing on a collapsed header looks like nothing happened.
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

  /// Show model reasoning. Display only.
  final bool showReasoning;

  /// UI language: `system`, or a specific language.
  /// A string (stored as-is in ui-prefs.json) like themeMode.
  final String locale;
  final ValueChanged<String>? onLocale;

  /// Send system notifications on new messages.
  final bool notifications;
  final ValueChanged<bool>? onNotifications;

  /// Appearance: 'system' / 'light' / 'dark'.
  ///
  /// A string, not ThemeMode: it is stored as-is in ui-prefs.json.
  final String themeMode;
  final ValueChanged<String>? onThemeMode;
  final ValueChanged<bool>? onShowReasoning;

  /// Null only in widget previews and tests that build this page without the Mac shell, where the
  /// switch has nothing to talk to and is therefore shown disabled rather than faked.
  final ValueChanged<bool>? onDockIcon;

  /// What the top-left X does: '' ask every time / 'collapse' collapse / 'close' dock icon only.
  final String closeAction;
  final ValueChanged<String>? onCloseAction;
  final String shortcut;
  final bool longPress;
  final ValueChanged<String> onShortcut;
  final ValueChanged<bool> onLongPress;
  final ValueChanged<String> onAction;
  final VoidCallback onKeyboardSettings;
  final VoidCallback? onClearAttachments;

  /// The foreground session: not a project → offer make project; else show its folder and role.
  final CompanionSession? projectSession;

  /// All project sessions — jump to any without opening it in the sidebar first.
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
  /// The hub page is served by the local harness on 127.0.0.1; opened on the Mac with Safari by default.
  Future<void> _openHub([String page = 'hub']) async {
    final url = 'http://127.0.0.1:39431/$page';
    try {
      await Process.start('open', ['-a', 'Safari', url]);
    } catch (_) {
      // If the browser cannot open, the user can paste the address; no dialog.
    }
  }

  Future<void> _openRemote(BuildContext context) => showDialog<void>(
        context: context,
        builder: (_) => RemoteSettings.dialog(harness: harness!),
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
              // Manual update check sits at the top like the other rows: someone looking for
              // am I current should not scroll the whole page.
              _section([
                const UpdateRow(),
                if (harness != null) PortableBackup(harness!),
              ], compact: true),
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
                      // Language names in their own language — someone lost in the UI will
                      // not recognise its name in the current UI language.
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
                  detail: tr("跟随系统时自动切换外观。"),
                ),
                _SettingToggle(
                  label: tr("显示 Dock 图标"),
                  value: dockIcon,
                  onChanged: onDockIcon,
                  detail: tr("关掉后 Pupu 只保留窗口，不再占用 Dock。"),
                ),
                // Reasoning only shows when the model actually reasons; the copy says so.
                _SettingToggle(
                  label: tr("显示思考过程"),
                  value: showReasoning,
                  onChanged: onShowReasoning,
                  detail: tr("显示模型的推理过程。关闭后不再记录。"),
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
                  detail: tr("收起回到灵动岛；关闭只留 Dock 图标。"),
                ),
              ]),
              // Notifications sit after display and before voice: low-frequency like
              // the rest, but far more used than voice.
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
                  detail: tr("有新回复时弹通知。关掉只剩 Dock 数字。"),
                ),
              ]),
              // Voice is split out from display: changed once a year, but mixing
              // pushes the common options far down.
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
                  detail: tr("按住说话，松开结束。文字留在输入框，检查后再发送。"),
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
              // One model entry only: the list, ending in connect a new model.
              _GroupLabel(tr("模型")),
              if (harness != null)
                PupuPanel(
                  // Zero padding: rows carry their own 16; the panel only draws background and border.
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
              // Abilities are a separate block from connections:
              // what pupu can do and where else pupu is are different questions.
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
              // Other ways to reach pupu: web (phone/tablet/another computer) and hub.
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
                      tr("用手机或电脑的浏览器打开这台 Mac 上的 Pupu。"),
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
                    onTap: () => _openHub(),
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
              _GroupLabel(tr("推送渠道")),
              _section([
                if (onWeixin != null) ...[
                  WeixinBinding(
                    status: channelStatus,
                    action: onWeixin!,
                    onRefresh: onChannelRefresh,
                  ),
                  const Divider(height: 24),
                ],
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
                      // Say why and when: refusals usually come from not knowing what it is for.
                      tr("需要系统的辅助功能权限，随时可以在系统设置里关掉。"),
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
                      tr("授权文件夹内直接运行；沙箱外单独确认。"),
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
                          style: PupuType.caption(context),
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
                      tr("Mac 与网页共用。可点开查看或撤销。"),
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
                      tr("绑一个目录、写一句职责，主会话就能把活派给它。历史不动。"),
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
                      // The main session dispatches; it cannot also receive.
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
                    // More than one project: list them; click to jump.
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
                        "只删图片，文字和记录保留。删了无法恢复。",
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
              // Small version line at the very bottom, outside the collapsed group.
              const _VersionFooter(),
            ],
          ),
        ),
      ),
    ),
  );

  /// Edit project: icon, folder and role. Pick a folder when possible; typing a path works too (e.g. an external disk).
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
        // 16, not 12: matches _SettingsGroup spacing.
        margin: const EdgeInsets.only(bottom: 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: children,
        ),
      );
}

/// One settings group in one panel, hairline between rows — no more a box per row;
///
/// rounded corners only on the group and the controls.
class _SettingsGroup extends StatelessWidget {
  const _SettingsGroup(this.children);
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final colors = PupuColors.of(context);
    final rows = <Widget>[];
    for (var i = 0; i < children.length; i++) {
      if (i > 0) {
        // Indent the hairline 16 to align with text, or it looks like an extra border.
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

/// One settings row: label left, control right — one row instead of two, which doubled height.
///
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
                ),
              ),
              const SizedBox(width: 12),
              // Controls size to content but must not squeeze the label: an expanded
              // dropdown would fill the row.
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

/// A switch row: the whole row is clickable, not just the toggle.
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
    // Tapping the label or the switch both count; the switch consumes its own gesture.
    onTap: onChanged == null ? null : () => onChanged!(!value),
    child: _SettingRow(
      label: label,
      control: Switch(value: value, onChanged: onChanged),
      detail: detail,
    ),
  );
}

/// Group title sharing the panel's 16pt left edge.
class _GroupLabel extends StatelessWidget {
  const _GroupLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => PupuSectionLabel(text, inset: 16);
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
  static const _resourceKinds = {
    'desktop-app',
    'host-project',
    'host-folders',
    'desktop-inventory',
  };
  static bool _isResource(Map<String, dynamic> item) =>
      _resourceKinds.contains(item['kind']);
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
  Widget build(BuildContext context) {
    final resources = widget.items.where(_isResource).toList();
    final ordered = resources.isEmpty
        ? widget.items
        : [
            ...resources,
            ...widget.items.where((item) => !_isResource(item)),
          ];
    final shown = _expanded
        ? ordered
        : (resources.isEmpty ? ordered.take(5) : resources);
    final hasHidden = shown.length < ordered.length;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final item in shown)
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
        if (_expanded || hasHidden)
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
}

/// Rarely changed settings collapse by default; a summary beside the title says what
/// is inside.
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

/// Version number at the bottom of settings; stays empty if unreadable.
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
      // Unreadable version is not an error — just hide it.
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
