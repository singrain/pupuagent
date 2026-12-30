import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../l10n/pupu_localizations.dart';

class PortableBackup extends StatelessWidget {
  const PortableBackup(this.harness, {super.key});
  final CompanionHarness harness;

  @override
  Widget build(BuildContext context) => ExpansionTile(
    key: const PageStorageKey('pupu-portable-backup'),
    title: Text(tr('备份与迁移')),
    children: [
      for (final restore in [false, true])
        ListTile(
          title: Text(restore ? tr('恢复到新目录') : tr('创建加密备份')),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => showDialog<void>(
            context: context,
            barrierDismissible: false,
            builder: (_) => _BackupDialog(harness, restore),
          ),
        ),
    ],
  );
}

class _BackupDialog extends StatefulWidget {
  const _BackupDialog(this.harness, this.restore);
  final CompanionHarness harness;
  final bool restore;
  @override
  State<_BackupDialog> createState() => _BackupDialogState();
}

class _BackupDialogState extends State<_BackupDialog> {
  String? folder, vault, error;
  List<CompanionSpace>? spaces;
  final selected = <String>{};
  bool busy = false;
  Map<String, dynamic>? result;

  Future<void> act(Future<void> Function() call) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await call();
    } catch (_) {
      error = tr('操作失败，请检查目录、密钥和备份大小。');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final restore = widget.restore;
    final label = restore ? tr('恢复到新目录') : tr('创建加密备份');
    final skipped = result?['skipped'] as List? ?? const [];
    return PopScope(
      canPop: !busy,
      child: AlertDialog(
        title: Text(label),
        scrollable: true,
        content: SizedBox(
          width: 440,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (result == null) ...[
                Text(
                  restore
                      ? tr('选择对应的备份和密钥目录。恢复到备份旁的新目录，不切换当前账号，不自动运行任务。')
                      : tr('分别选择两个独立目录，妥善保管密钥。最多 64 MiB，不含登录凭据，外部空间需另选。'),
                ),
                for (final key in [false, true])
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(key ? tr('密钥目录') : tr('备份目录')),
                    subtitle: Text((key ? vault : folder) ?? tr('选择')),
                    trailing: const Icon(Icons.folder_open),
                    onTap: busy
                        ? null
                        : () => act(() async {
                            final path = await widget.harness
                                .pickBackupFolder();
                            if (path != null) {
                              if (key) {
                                vault = path;
                              } else {
                                folder = path;
                              }
                            }
                          }),
                  ),
                if (!restore && spaces == null)
                  TextButton(
                    onPressed: busy
                        ? null
                        : () => act(() async {
                            spaces = await widget.harness.listSpaces();
                          }),
                    child: Text(tr('选择要额外备份的空间目录')),
                  ),
                if (spaces != null) ...[
                  Text(
                    spaces!.isEmpty ? tr('暂无空间') : tr('选中后将包含目录下的全部文件，请先核对路径。'),
                  ),
                  for (final space in spaces!)
                    CheckboxListTile(
                      title: Text(space.title),
                      subtitle: Text(space.path),
                      value: selected.contains(space.path),
                      onChanged: busy || space.path.isEmpty
                          ? null
                          : (value) => setState(() {
                              if (value == true) {
                                selected.add(space.path);
                              } else {
                                selected.remove(space.path);
                              }
                            }),
                    ),
                ],
              ] else ...[
                Text(tr('已完成')),
                SelectableText(
                  [
                    result!['target'],
                    result!['keyDir'],
                  ].whereType<String>().join('\n'),
                ),
                if (skipped.isNotEmpty)
                  Text(tr('未包含的空间：{0}', [skipped.join('、')])),
              ],
              if (busy) const LinearProgressIndicator(),
              if (error != null)
                Text(
                  error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: busy ? null : () => Navigator.pop(context),
            child: Text(tr('关闭')),
          ),
          if (result == null)
            FilledButton(
              onPressed:
                  busy || folder == null || vault == null || folder == vault
                  ? null
                  : () => act(() async {
                      result = await widget.harness.portableBackup(
                        folder!,
                        vault!,
                        restore,
                        include: selected.toList(),
                      );
                    }),
              child: Text(label),
            ),
        ],
      ),
    );
  }
}
