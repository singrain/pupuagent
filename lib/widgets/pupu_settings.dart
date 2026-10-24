import 'package:flutter/material.dart';

import 'pupu_icon.dart';
import '../ui/pupu_ui.dart';

class PupuSettings extends StatelessWidget {
  const PupuSettings({
    super.key,
    required this.displayMode,
    required this.onDisplayMode,
    required this.shortcut,
    required this.longPress,
    required this.onShortcut,
    required this.onLongPress,
    required this.onAction,
    required this.onKeyboardSettings,
    // Attachment management lives here rather than in the conversation list: the list is for
    // choosing a conversation, and the user asked for one place to manage attachments.
    this.onClearAttachments,
    this.remoteSettings,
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
  });
  final List<Map<String, dynamic>> trustedOperations;
  final ValueChanged<String>? onRevokeOperationTrust;
  final Widget? remoteSettings;
  final List<String> trustedCommandFolders;
  final ValueChanged<String>? onRevokeCommandTrust;
  final List<String> folders;
  final bool foldersBusy;
  final String? foldersError;
  final VoidCallback onReloadFolders, onAddFolders;
  final ValueChanged<String> onRemoveFolder;
  final String displayMode;
  final ValueChanged<String> onDisplayMode;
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
      padding: const EdgeInsets.only(bottom: 16),
      child: Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('设置', style: PupuType.title),
              const SizedBox(height: 20),
              _section([
                PupuNavigationTile(
                  leading: const PupuIcon(PupuSymbol.settings, size: 17),
                  title: const Text('设置模型', style: PupuType.label),
                  trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                  onTap: () => onAction('设置模型'),
                ),
                PupuNavigationTile(
                  leading: const PupuIcon(PupuSymbol.settings, size: 17),
                  title: const Text('能力中心', style: PupuType.label),
                  trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                  onTap: () => onAction('能力中心'),
                ),
              ]),
              _section([
                const Text('显示模式', style: PupuType.section),
                const SizedBox(height: 8),
                SegmentedButton<String>(
                  segments: const [
                    ButtonSegment(value: 'desktop', label: Text('桌面宠物')),
                    ButtonSegment(value: 'island', label: Text('灵动岛')),
                  ],
                  selected: {displayMode},
                  showSelectedIcon: false,
                  style: const ButtonStyle(
                    visualDensity: VisualDensity.compact,
                    textStyle: WidgetStatePropertyAll(TextStyle(fontSize: 12)),
                  ),
                  onSelectionChanged: (value) => onDisplayMode(value.first),
                ),
                const SizedBox(height: 8),
                const Text('灵动岛常驻屏幕顶部，点击展开聊天。', style: PupuType.hint),
              ]),
              _section([
                const Text('语音输入', style: PupuType.section),
                const SizedBox(height: 8),
                const Text(
                  '按住说话，松开结束。使用 Apple 系统离线识别，文字留在输入框，检查后再发送。',
                  style: PupuType.hint,
                ),
                const SizedBox(height: 10),
                const Text('长按快捷键', style: TextStyle(fontSize: 12)),
                PupuSelect<String>(
                  icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
                  value: shortcut,
                  items: shortcuts.entries
                      .map(
                        (e) => DropdownMenuItem(
                          value: e.key,
                          child: Text(e.value),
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
                  title: const Text(
                    '长按 Pupu 使用语音输入',
                    style: TextStyle(fontSize: 12),
                  ),
                  value: longPress,
                  onChanged: onLongPress,
                ),
                TextButton(
                  onPressed: onKeyboardSettings,
                  child: const Text(
                    '打开 Mac 语音识别权限',
                    style: TextStyle(fontSize: 12),
                  ),
                ),
              ]),
              if (remoteSettings != null) _section([remoteSettings!]),
              _section([
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        '已授权文件夹',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                    TextButton.icon(
                      onPressed: foldersBusy ? null : onAddFolders,
                      icon: const PupuIcon(PupuSymbol.plus, size: 16),
                      label: const Text('添加', style: TextStyle(fontSize: 12)),
                    ),
                  ],
                ),
                const Text('移除只取消访问权限，不会删除文件。', style: PupuType.hint),
                if (foldersBusy)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12),
                    child: LinearProgressIndicator(minHeight: 2),
                  ),
                if (!foldersBusy && folders.isEmpty && foldersError == null)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 14),
                    child: Text('还没有授权文件夹', style: PupuType.hint),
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
                                style: PupuType.label,
                              ),
                              const SizedBox(height: 3),
                              Text(
                                path,
                                style: const TextStyle(
                                  fontSize: 11,
                                  height: 1.4,
                                  color: PupuColors.muted,
                                ),
                              ),
                            ],
                          ),
                        ),
                        IconButton(
                          tooltip: '移除授权：$path',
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
              ]),
              _section([
                const Text('沙箱内命令', style: PupuType.section),
                const SizedBox(height: 8),
                const Text(
                  '沙箱内运行命令可选择「始终允许此文件夹」。沙箱外命令需要单独授权，在下方管理；系统权限仍由 macOS 管理。',
                  style: PupuType.hint,
                ),
                if (trustedCommandFolders.isEmpty)
                  const Padding(
                    padding: EdgeInsets.only(top: 10),
                    child: Text('沙箱内命令尚未设置始终允许', style: PupuType.hint),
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
                      child: const Text('撤销', style: TextStyle(fontSize: 12)),
                    ),
                  ),
              ]),
              _section([
                const Text('始终允许的操作', style: PupuType.section),
                const SizedBox(height: 8),
                const Text(
                  '沙箱外命令可按项目始终允许，日常电脑操作可按应用始终允许，Mac 与手机共用。'
                  '换项目、应用或模型服务商会重新申请；旧版准确操作授权不会自动扩大。取消后，下次操作需要确认。'
                  'macOS 系统隐私权限仍由系统管理。',
                  style: PupuType.hint,
                ),
                if (trustedOperations.isEmpty)
                  const Padding(
                    padding: EdgeInsets.only(top: 10),
                    child: Text('尚未始终允许任何操作', style: PupuType.hint),
                  ),
                for (final operation in trustedOperations)
                  PupuNavigationTile(
                    leading: const PupuIcon(PupuSymbol.settings, size: 16),
                    title: Text(
                      operation['label'] as String? ?? '已允许的操作',
                      style: PupuType.label,
                    ),
                    subtitle: Text(
                      operation['scope'] as String? ?? '',
                      style: PupuType.hint,
                    ),
                    trailing: TextButton(
                      onPressed: onRevokeOperationTrust == null
                          ? null
                          : () => onRevokeOperationTrust!(
                              operation['id'] as String,
                            ),
                      child: const Text('取消始终允许'),
                    ),
                  ),
              ]),
              _section([
                const Text('附件', style: PupuType.section),
                const SizedBox(height: 8),
                const Text(
                  '会话里的附件在这里统一处理，不占会话列表。删除只是从列表里隐藏，'
                  '图片内容仍在本地会话记录中，本机没有另外保存副本；清除后无法恢复。',
                  style: PupuType.hint,
                ),
                const SizedBox(height: 6),
                if (onClearAttachments != null)
                  TextButton(
                    onPressed: onClearAttachments,
                    child: const Text(
                      '清除本会话附件',
                      style: TextStyle(fontSize: 12),
                    ),
                  ),
              ]),
            ],
          ),
        ),
      ),
    ),
  );

  Widget _section(List<Widget> children) => PupuPanel(
    margin: const EdgeInsets.only(bottom: 16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: children,
    ),
  );
}
