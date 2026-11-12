import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';

import 'pupu_channel_binding.dart';
import 'pupu_icon.dart';
import 'model_section.dart';
import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';

class PupuSettings extends StatelessWidget {
  const PupuSettings({
    super.key,
    required this.displayMode,
    required this.onDisplayMode,
    this.dockIcon = true,
    this.onDockIcon,
    required this.shortcut,
    required this.longPress,
    required this.onShortcut,
    required this.onLongPress,
    required this.onAction,
    required this.onKeyboardSettings,
    // Attachment management lives here rather than in the conversation list: the list is for
    // choosing a conversation, and the user asked for one place to manage attachments.
    this.onClearAttachments,
    this.scrollStorageKey,
    this.folderSectionKey,
    this.commandSectionKey,
    this.operationSectionKey,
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
  final List<Map<String, dynamic>> trustedOperations;
  final ValueChanged<String>? onRevokeOperationTrust;
  final Key? scrollStorageKey;
  final Key? folderSectionKey, commandSectionKey, operationSectionKey;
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
  /// Null only in widget previews and tests that build this page without the Mac shell, where the
  /// switch has nothing to talk to and is therefore shown disabled rather than faked.
  final ValueChanged<bool>? onDockIcon;
  final String shortcut;
  final bool longPress;
  final ValueChanged<String> onShortcut;
  final ValueChanged<bool> onLongPress;
  final ValueChanged<String> onAction;
  final VoidCallback onKeyboardSettings;
  final VoidCallback? onClearAttachments;
  static const shortcuts = {
    'control': 'Control',
    'option': 'Option',
    'controlOption': 'Control + Option',
    'controlShift': 'Control + Shift',
    'commandOption': 'Command + Option',
    'off': '关闭快捷键',
  };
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
              PupuSectionLabel(tr("连接与能力")),
              _section([
                PupuNavigationTile(
                  leading: const PupuIcon(PupuSymbol.settings, size: 17),
                  title: Text(tr("设置模型"), style: PupuType.label(context)),
                  trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                  onTap: () => onAction('设置模型'),
                ),
                PupuNavigationTile(
                  leading: const PupuIcon(PupuSymbol.grid, size: 17),
                  title: Text(tr("能力中心"), style: PupuType.label(context)),
                  trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                  onTap: () => onAction('能力中心'),
                ),
              ], compact: true),
              if (harness != null) ...[
                PupuSectionLabel(tr("模型")),
                _section([
                  ModelSection(harness: harness!),
                ], compact: true),
              ],
              PupuSectionLabel(tr("陪伴方式")),
              _section([
                Text(tr("显示模式"), style: PupuType.section(context)),
                const SizedBox(height: 8),
                SegmentedButton<String>(
                  segments: [
                    ButtonSegment(value: 'desktop', label: Text(tr("桌面宠物"))),
                    ButtonSegment(value: 'island', label: Text(tr("灵动岛"))),
                  ],
                  selected: {displayMode},
                  showSelectedIcon: false,
                  style: ButtonStyle(
                    visualDensity: VisualDensity.compact,
                    textStyle: WidgetStatePropertyAll(PupuType.hint(context)),
                  ),
                  onSelectionChanged: (value) => onDisplayMode(value.first),
                ),
                const SizedBox(height: 8),
                Text(tr("灵动岛常驻屏幕顶部，点击展开聊天。"), style: PupuType.hint(context)),
                const SizedBox(height: 4),
                SwitchListTile(
                  shape: PupuTheme.controlShape,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                  dense: true,
                  title: Text(tr("显示 Dock 图标"), style: PupuType.hint(context)),
                  value: dockIcon,
                  onChanged: onDockIcon,
                ),
                Text(tr("关掉后 Pupu 只保留窗口，不再占用 Dock。"), style: PupuType.caption(context)),
              ]),
              _section([
                Text(tr("语音输入"), style: PupuType.section(context)),
                const SizedBox(height: 8),
                Text(
                  tr("按住说话，松开结束。使用 Apple 系统离线识别，文字留在输入框，检查后再发送。"),
                  style: PupuType.hint(context),
                ),
                const SizedBox(height: 10),
                Text(tr("长按快捷键"), style: PupuType.hint(context)),
                PupuSelect<String>(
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
                SwitchListTile(
                  shape: PupuTheme.controlShape,
                  contentPadding: const EdgeInsets.symmetric(horizontal: 12),
                  dense: true,
                  title: Text(tr("长按 Pupu 使用语音输入"), style: PupuType.hint(context)),
                  value: longPress,
                  onChanged: onLongPress,
                ),
                TextButton(
                  onPressed: onKeyboardSettings,
                  child: Text(tr("打开 Mac 语音识别权限"), style: PupuType.hint(context)),
                ),
              ]),
              _section([
                PupuNavigationTile(
                  leading: const PupuIcon(PupuSymbol.phone, size: 17),
                  title: Text(tr("手机远程连接"), style: PupuType.label(context)),
                  subtitle: Text(tr("在能力中心管理连接和设备"), style: PupuType.caption(context)),
                  trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                  onTap: () => onAction('手机远程连接'),
                ),
              ], compact: true),
              PupuSectionLabel(tr("连接")),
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
              PupuSectionLabel(tr("权限与数据")),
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
                Text(tr("移除只取消访问权限，不会删除文件。"), style: PupuType.hint(context)),
                if (foldersBusy)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12),
                    child: LinearProgressIndicator(minHeight: 2),
                  ),
                if (!foldersBusy && folders.isEmpty && foldersError == null)
                  Padding(
                    padding: EdgeInsets.symmetric(vertical: 14),
                    child: Text(tr("还没有授权文件夹"), style: PupuType.hint(context)),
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
                Text(tr("允许的文件夹内可直接运行沙箱命令；沙箱外操作单独确认。"), style: PupuType.hint(context)),
                if (trustedCommandFolders.isEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 10),
                    child: Text(tr("沙箱内命令尚未设置始终允许"), style: PupuType.hint(context)),
                  ),
                for (final path in trustedCommandFolders)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    dense: true,
                    title: Text(
                      path.split('/').last,
                      style: const TextStyle(fontSize: 12),
                    ),
                    subtitle: Text(path, style: const TextStyle(fontSize: 10)),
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
                  tr("Mac 与手机共用。点开查看完整范围或撤销；撤销后，下次操作重新确认。"),
                  style: PupuType.hint(context),
                ),
                if (trustedOperations.isEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 10),
                    child: Text(tr("尚未始终允许任何操作"), style: PupuType.hint(context)),
                  ),
                if (trustedOperations.isNotEmpty)
                  _OperationGrants(
                    items: trustedOperations,
                    onRevoke: onRevokeOperationTrust,
                  ),
              ], anchor: operationSectionKey),
              _section([
                Text(tr("附件"), style: PupuType.section(context)),
                const SizedBox(height: 8),
                Text(
                  tr(
                    "会话里的附件在这里统一处理，不占会话列表。删除只是从列表里隐藏，图片内容仍在本地会话记录中，本机没有另外保存副本；清除后无法恢复。",
                  ),
                  style: PupuType.hint(context),
                ),
                const SizedBox(height: 6),
                if (onClearAttachments != null)
                  TextButton(
                    onPressed: onClearAttachments,
                    child: Text(tr("清除本会话附件"), style: PupuType.hint(context)),
                  ),
              ]),
            ],
          ),
        ),
      ),
    ),
  );

  Widget _section(List<Widget> children, {bool compact = false, Key? anchor}) =>
      PupuPanel(
        key: anchor,
        padding: EdgeInsets.all(compact ? 4 : 16),
        margin: const EdgeInsets.only(bottom: 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: children,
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
