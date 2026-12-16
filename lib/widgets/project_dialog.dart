import '../l10n/pupu_localizations.dart';

import 'package:flutter/material.dart';

import '../ui/pupu_ui.dart';
import 'pupu_icon.dart';

/// Project edit sheet: icon + folder + one-line role; returns (folder, role, icon), null on cancel.
///
/// Shared by settings and the sidebar menu, so not private to one page.
class ProjectDialog extends StatefulWidget {
  const ProjectDialog({
    super.key,
    required this.title,
    required this.root,
    required this.brief,
    this.icon = '',
    this.onPick,
  });
  final String title, root, brief, icon;
  final Future<String?> Function()? onPick;

  @override
  State<ProjectDialog> createState() => _ProjectDialogState();
}

class _ProjectDialogState extends State<ProjectDialog> {
  late final _root = TextEditingController(text: widget.root);
  late final _brief = TextEditingController(text: widget.brief);
  late String _icon = widget.icon.isEmpty ? defaultProjectIcon : widget.icon;
  bool _picking = false;

  @override
  void dispose() {
    _root.dispose();
    _brief.dispose();
    super.dispose();
  }

  /// An icon option: selected by background and weight, no border.
  Widget _choice(String id) {
    final colors = PupuColors.of(context);
    final selected = _icon == id;
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      child: GestureDetector(
        onTap: () => setState(() => _icon = id),
        child: Container(
          width: 34,
          height: 34,
          decoration: BoxDecoration(
            color: selected ? colors.selected : Colors.transparent,
            borderRadius: BorderRadius.circular(8),
          ),
          child: Center(
            child: PupuIcon(
              projectSymbol(id),
              size: 18,
              color: selected ? colors.text : colors.secondary,
            ),
          ),
        ),
      ),
    );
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
        Text(tr("图标"), style: PupuType.hint(context)),
        const SizedBox(height: 6),
        Wrap(
          spacing: 2,
          runSpacing: 2,
          children: [for (final id in projectIconIds) _choice(id)],
        ),
        const SizedBox(height: 14),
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
        onPressed: () => Navigator.pop(
          context,
          (_root.text.trim(), _brief.text.trim(), _icon),
        ),
        child: Text(tr("保存")),
      ),
    ],
  );
}
