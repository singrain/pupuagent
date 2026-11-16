import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';

import '../ui/pupu_ui.dart';

/// 项目编辑弹层：目录 + 一句职责。返回 (目录, 职责)，取消时给 null。
///
/// 设置页和侧栏右键菜单都要用它，所以它站在公共位置，而不是任何一个页面的私有类。
class ProjectDialog extends StatefulWidget {
  const ProjectDialog({
    super.key,
    required this.title,
    required this.root,
    required this.brief,
    this.onPick,
  });
  final String title, root, brief;
  final Future<String?> Function()? onPick;

  @override
  State<ProjectDialog> createState() => _ProjectDialogState();
}

class _ProjectDialogState extends State<ProjectDialog> {
  late final _root = TextEditingController(text: widget.root);
  late final _brief = TextEditingController(text: widget.brief);
  bool _picking = false;

  @override
  void dispose() {
    _root.dispose();
    _brief.dispose();
    super.dispose();
  }

  Future<void> _pick() async {
    final pick = widget.onPick;
    if (pick == null || _picking) return;
    setState(() => _picking = true);
    try {
      final path = await pick();
      if (path != null && path.isNotEmpty && mounted) _root.text = path;
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(widget.title),
    content: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(tr("绑定的目录（可留空，派活时沿用全局授权）"), style: PupuType.hint(context)),
        const SizedBox(height: 6),
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _root,
                style: const TextStyle(fontSize: 13),
                decoration: InputDecoration(hintText: tr("目录路径")),
              ),
            ),
            const SizedBox(width: 8),
            TextButton(
              onPressed: _picking ? null : _pick,
              child: Text(tr("选择…")),
            ),
          ],
        ),
        const SizedBox(height: 12),
        Text(tr("这个项目是干什么的（一句话）"), style: PupuType.hint(context)),
        const SizedBox(height: 6),
        TextField(
          controller: _brief,
          maxLength: 80,
          style: const TextStyle(fontSize: 13),
          decoration: InputDecoration(hintText: tr("例如：打水漂小游戏的玩法与关卡")),
        ),
      ],
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: Text(tr("取消")),
      ),
      TextButton(
        onPressed: () =>
            Navigator.pop(context, (_root.text.trim(), _brief.text.trim())),
        child: Text(tr("保存")),
      ),
    ],
  );
}
