import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';

/// The latest unanswered card, or null.
///
/// The mini window shows the last turn only, so search back to the first answerable
/// card; answered or skipped (empty string) don't count.
CompanionMessage? pendingChoice(
  List<CompanionMessage> thread, {
  required bool Function(String? id) answered,
}) {
  for (final message in thread.reversed) {
    if (message.choice == null) continue;
    if (answered(message.id)) return null;
    return message;
  }
  return null;
}

/// A choice card: options below the question. Two states in one widget: open
///
/// (onSelect set, options clickable) and resolved (resolvedLabel passed, read-only record).
///
/// The card is a convenience; typing ignores it and it becomes void too.
class ChoiceCard extends StatelessWidget {
  const ChoiceCard({
    super.key,
    required this.choice,
    this.onSelect,
    this.resolvedLabel,
    this.disabled = false,
  });

  final CompanionChoice choice;

  /// Selection callback with the option itself; null = not clickable.
  final void Function(CompanionChoiceOption option)? onSelect;

  /// What was chosen; non-empty = read-only.
  ///
  /// Empty string means skipped by typing: dimmed, unclickable, no choice claimed.
  final String? resolvedLabel;

  /// Temporarily unclickable (Pupu is replying): still shown.
  final bool disabled;

  bool get _live => onSelect != null && resolvedLabel == null;

  /// Skipped card: no chosen label, just dimmed.
  bool get _skipped => resolvedLabel != null && resolvedLabel!.isEmpty;

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(maxWidth: 600),
      margin: const EdgeInsets.only(top: 2, bottom: 4),
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
      decoration: BoxDecoration(
        color: PupuColors.of(context).panel,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: PupuColors.of(context).border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < choice.options.length; i++) ...[
            if (i > 0) const SizedBox(height: 8),
            _option(context, choice.options[i], resolvedLabel),
          ],
          if (_skipped) ...[
            const SizedBox(height: 8),
            Text('这张卡当时没用上', style: PupuType.caption(context)),
          ],
          if (_live && choice.allowFreeText) ...[
            const SizedBox(height: 8),
            Text('也可以直接打字，不用管这些选项', style: PupuType.caption(context)),
          ],
        ],
      ),
    );
  }

  Widget _option(
    BuildContext context,
    CompanionChoiceOption option,
    String? resolved,
  ) {
    final skipped = resolved != null && resolved.isEmpty;
    final chosen = resolved != null && resolved == option.label;
    // After choosing, the chosen row stays solid and the rest fade — no strike-through: not void, just not taken.
    final dimmed = skipped || (resolved != null && !chosen);
    final enabled = _live && !disabled;

    final content = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 20,
          height: 20,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: chosen ? PupuColors.of(context).accent : PupuColors.of(context).surface,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(
              color: chosen ? PupuColors.of(context).accent : PupuColors.of(context).border,
            ),
          ),
          child: Text(
            option.id,
            style: PupuType.caption(context).copyWith(
              fontSize: 11,
              fontWeight: FontWeight.w600,
              color: chosen ? PupuColors.of(context).surface : PupuColors.of(context).secondary,
            ),
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                option.label,
                style: PupuType.body(context).copyWith(
                  color: dimmed ? PupuColors.of(context).disabled : PupuColors.of(context).text,
                  fontWeight: chosen ? FontWeight.w600 : FontWeight.w400,
                ),
              ),
              if (option.hint.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(
                  option.hint,
                  style: PupuType.caption(context).copyWith(
                    color: dimmed ? PupuColors.of(context).disabled : PupuColors.of(context).secondary,
                  ),
                ),
              ],
            ],
          ),
        ),
      ],
    );

    if (!enabled) {
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        child: Opacity(opacity: dimmed ? 0.55 : 1, child: content),
      );
    }
    return _PressableTile(
      onTap: () => onSelect!(option),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        child: content,
      ),
    );
  }
}

/// Hover changes the background only, never padding (that would shake the layout).
class _PressableTile extends StatefulWidget {
  const _PressableTile({required this.onTap, required this.child});

  final VoidCallback onTap;
  final Widget child;

  @override
  State<_PressableTile> createState() => _PressableTileState();
}

class _PressableTileState extends State<_PressableTile> {
  bool _hover = false;
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() {
        _hover = false;
        _down = false;
      }),
      child: GestureDetector(
        onTapDown: (_) => setState(() => _down = true),
        onTapCancel: () => setState(() => _down = false),
        onTapUp: (_) => setState(() => _down = false),
        onTap: widget.onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 90),
          decoration: BoxDecoration(
            color: _down
                ? PupuColors.of(context).pressed
                : _hover
                ? PupuColors.of(context).hover
                : Colors.transparent,
            borderRadius: BorderRadius.circular(8),
          ),
          child: widget.child,
        ),
      ),
    );
  }
}
