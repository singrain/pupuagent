import 'package:flutter/material.dart';

import '../agent/companion_harness.dart';
import '../ui/pupu_ui.dart';

/// 最近一张还没人回答的卡片，没有就是 null。
///
/// 小窗只显示最近一轮，所以只往回找到第一张还能回答的卡为止：已经选过、
/// 或者被打字略过（记成空串）的那些都不算。翻过头就说明这张卡已经过去了，
/// 不该拿旧问题占着小窗。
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

/// 一条「选择题」：问题下面列几个可点的选项。
///
/// 两种状态在同一个 widget 里：
///  - 还没选：[onSelect] 有值，选项可点。
///  - 已经失效（用户点了别的、或者干脆打字回复了）：传 [resolvedLabel]，
///    整张卡片变成只读的时间记录，说明当时问了什么、选了哪个。
///
/// 卡片只是省事，不是唯一入口。用户任何时候都能忽略它直接打字，
/// 那种情况下它也作废——否则聊天里会留着一张永远没人点、也没人答的卡片。
class ChoiceCard extends StatelessWidget {
  const ChoiceCard({
    super.key,
    required this.choice,
    this.onSelect,
    this.resolvedLabel,
    this.disabled = false,
  });

  final CompanionChoice choice;

  /// 选中的回调，参数是选项本身。为 null 时不响应点击。
  final void Function(CompanionChoiceOption option)? onSelect;

  /// 已经选过什么。非空即只读。
  ///
  /// 空串是一个有意义的取值：当时这张卡被略过了（用户直接打字），
  /// 于是整个卡片沉下去、不能再点，也不能谎称选了哪一项。
  final String? resolvedLabel;

  /// 暂时点不了（比如 Pupu 正在回答）。不禁用整张卡片的显示，只是不给点。
  final bool disabled;

  bool get _live => onSelect != null && resolvedLabel == null;

  /// 被略过的卡片：不显示任何“已选”，只淡化。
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
    // 选过之后只留选中那行有实感，其余淡下去——不做删除线，那不是「作废」，是「没走这条」。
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

/// 悬停只换底色，不改内边距——改 padding 会让整块布局抖一下。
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
