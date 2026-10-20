import 'package:flutter/material.dart';

import 'pupu_icon.dart';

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
  });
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
              const Text(
                '设置',
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 20),
              _section([
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  leading: const PupuIcon(PupuSymbol.settings, size: 17),
                  title: const Text('设置模型', style: TextStyle(fontSize: 12)),
                  trailing: const PupuIcon(PupuSymbol.chevronRight, size: 16),
                  onTap: () => onAction('设置模型'),
                ),
              ]),
              _section([
                const Text(
                  '显示模式',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                ),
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
                const Text(
                  '灵动岛常驻屏幕顶部，点击展开聊天。',
                  style: TextStyle(fontSize: 12, color: Color(0xFF888888)),
                ),
              ]),
              _section([
                const Text(
                  '语音输入',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 8),
                const Text(
                  '按住说话，松开结束。使用 Apple 系统离线识别，文字留在输入框，检查后再发送。',
                  style: TextStyle(
                    fontSize: 12,
                    height: 1.6,
                    color: Color(0xFF888888),
                  ),
                ),
                const SizedBox(height: 10),
                const Text('长按快捷键', style: TextStyle(fontSize: 12)),
                DropdownButton<String>(
                  isExpanded: true,
                  icon: const PupuIcon(PupuSymbol.chevronDown, size: 16),
                  value: shortcut,
                  style: const TextStyle(
                    fontSize: 12,
                    color: Color(0xFF333333),
                  ),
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
                SwitchListTile.adaptive(
                  contentPadding: EdgeInsets.zero,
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
                const Text(
                  '移除只取消访问权限，不会删除文件。',
                  style: TextStyle(
                    fontSize: 12,
                    height: 1.6,
                    color: Color(0xFF888888),
                  ),
                ),
                if (foldersBusy)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12),
                    child: LinearProgressIndicator(minHeight: 2),
                  ),
                if (!foldersBusy && folders.isEmpty && foldersError == null)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 14),
                    child: Text(
                      '还没有授权文件夹',
                      style: TextStyle(fontSize: 12, color: Color(0xFF888888)),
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
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w500,
                                ),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                path,
                                style: const TextStyle(
                                  fontSize: 11,
                                  height: 1.4,
                                  color: Color(0xFF888888),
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
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          foldersError!,
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xFFAA5145),
                          ),
                        ),
                      ),
                      TextButton(
                        onPressed: foldersBusy ? null : onReloadFolders,
                        child: const Text('重试'),
                      ),
                    ],
                  ),
              ]),
              _section([
                const Text(
                  '命令执行',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 8),
                const Text(
                  '运行命令时可选择「始终允许此文件夹」。仅对已授权目录生效，随时可在这里恢复逐次确认；系统权限仍由 macOS 管理。',
                  style: TextStyle(
                    fontSize: 12,
                    height: 1.6,
                    color: Color(0xFF888888),
                  ),
                ),
                if (trustedCommandFolders.isEmpty)
                  const Padding(
                    padding: EdgeInsets.only(top: 10),
                    child: Text(
                      '所有命令均需确认',
                      style: TextStyle(fontSize: 12, color: Color(0xFF888888)),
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
                const Text(
                  '附件',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                ),
                const SizedBox(height: 8),
                const Text(
                  '会话里的附件在这里统一处理，不占会话列表。删除只是从列表里隐藏，'
                  '图片内容仍在本地会话记录中，本机没有另外保存副本；清除后无法恢复。',
                  style: TextStyle(
                    fontSize: 12,
                    height: 1.6,
                    color: Color(0xFF888888),
                  ),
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

  Widget _section(List<Widget> children) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: Material(
      color: const Color(0xFFF8FAFC),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: const BorderSide(color: Color(0xFFE8EDF1)),
      ),
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: children,
        ),
      ),
    ),
  );
}
