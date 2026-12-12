import '../l10n/pupu_localizations.dart';

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:markdown/markdown.dart' as md;

import 'pupu_icon.dart';
import '../ui/pupu_ui.dart';

/// A fenced code block with a copy button in its top-right corner.
///
/// The button is overlaid rather than placed in a row, so it never widens the
/// code, never competes with the horizontal scroll, and adding it cannot change
/// how the block is laid out.
class CopyableCodeBlock extends StatefulWidget {
  const CopyableCodeBlock({super.key, required this.code});

  final String code;

  @override
  State<CopyableCodeBlock> createState() => _CopyableCodeBlockState();
}

class _CopyableCodeBlockState extends State<CopyableCodeBlock> {
  static const Duration _resetDelay = Duration(milliseconds: 1200);

  bool _copied = false;
  Timer? _reset;

  @override
  void dispose() {
    _reset?.cancel();
    super.dispose();
  }

  Future<void> _copy() async {
    await Clipboard.setData(ClipboardData(text: widget.code));
    if (!mounted) return;
    setState(() => _copied = true);
    _reset?.cancel();
    _reset = Timer(_resetDelay, () {
      if (mounted) setState(() => _copied = false);
    });
  }

  @override
  Widget build(BuildContext context) => Stack(
    children: [
      Container(
        width: double.infinity,
        decoration: BoxDecoration(
          color: PupuColors.of(context).panel,
          borderRadius: BorderRadius.all(Radius.circular(10)),
        ),
        // Extra right padding keeps the first line clear of the copy button.
        padding: const EdgeInsets.fromLTRB(12, 10, 40, 10),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Text(
            widget.code,
            style: TextStyle(
              fontFamily: 'monospace',
              fontSize: 12,
              color: PupuColors.of(context).text,
            ),
          ),
        ),
      ),
      Positioned(
        top: 2,
        // 不能贴着右边缘：代码块旁边就是滚动条，按到滚动条上会变成拖动而不是复制。
        // 12pt 把它让开一个鼠标指针的宽度，视觉上也不会散。
        right: 12,
        child: IconButton(
          tooltip: _copied ? tr("已复制") : tr("复制代码"),
          onPressed: _copy,
          icon: PupuIcon(
            _copied ? PupuSymbol.check : PupuSymbol.copy,
            size: 13,
          ),
          color: PupuColors.of(context).secondary,
          padding: EdgeInsets.zero,
          constraints: const BoxConstraints(minWidth: 24, minHeight: 24),
          visualDensity: VisualDensity.compact,
        ),
      ),
    ],
  );
}

/// Replaces fenced blocks with [CopyableCodeBlock].
///
/// The package only consults a builder for a node when that node's tag matches,
/// and the fenced block is a `pre`, so inline `code` keeps its default rendering
/// and gets no button.
class _CodeBlockBuilder extends MarkdownElementBuilder {
  @override
  bool isBlockElement() => true;

  @override
  Widget? visitText(md.Text text, TextStyle? preferredStyle) =>
      CopyableCodeBlock(code: text.text);
}

/// Content never loads model-supplied local files or remote images automatically.
/// 这个链接是不是应用自己的动作（`pupu://`）。
///
/// 单独抽出来是为了让“哪种链接归谁管”只有一个判据：外部链接给浏览器，
/// 应用内动作给宿主。两处各写一份的话，新加一种链接时总会漏掉一边。
bool isInAppLink(String url) => Uri.tryParse(url)?.scheme == 'pupu';

class MessageMarkdown extends StatefulWidget {
  const MessageMarkdown({
    super.key,
    required this.data,
    this.onOpenLink,
    this.onQuote,
  });

  final String data;
  final Future<void> Function(String url)? onOpenLink;

  /// Called with the selected text when the user taps the quote affordance that
  /// appears next to a selection. Null keeps the message read-only.
  final ValueChanged<String>? onQuote;

  @override
  State<MessageMarkdown> createState() => _MessageMarkdownState();
}

class _MessageMarkdownState extends State<MessageMarkdown> {
  /// 样式表只跟当前主题有关，不必每帧重算。
  ///
  /// 以前是在 build 里 MarkdownStyleSheet.fromTheme(...).copyWith(...)：每一帧都
  /// 现造一份带十几个 TextStyle 的样式表，而流式输出时一秒钟要重建很多次，
  /// 其中大部分没人看得见。主题不变就只算一次。
  MarkdownStyleSheet? _styleSheet;
  ThemeData? _styleSheetTheme;

  MarkdownStyleSheet _sheetFor(ThemeData theme, TextStyle body) {
    if (identical(theme, _styleSheetTheme) && _styleSheet != null) {
      return _styleSheet!;
    }
    _styleSheetTheme = theme;
    _styleSheet = MarkdownStyleSheet.fromTheme(theme).copyWith(
      p: body,
      h1: body.copyWith(fontSize: 19, fontWeight: FontWeight.w600),
      h2: body.copyWith(fontSize: 17, fontWeight: FontWeight.w600),
      h3: body.copyWith(fontSize: 15, fontWeight: FontWeight.w600),
      listBullet: body,
      a: body.copyWith(
        color: PupuColors.of(context).accent,
        decoration: TextDecoration.underline,
      ),
      code: TextStyle(
        fontFamily: 'monospace',
        fontSize: 12,
        color: PupuColors.of(context).text,
        backgroundColor: PupuColors.of(context).panel,
      ),
      blockquote: body,
      blockquoteDecoration: BoxDecoration(
        color: PupuColors.of(context).panel,
      ),
      blockSpacing: 12,
    );
    return _styleSheet!;
  }

  String? _selected;
  Offset? _anchor;

  /// Bumping this rebuilds the [SelectionArea] with a new key, which is the only
  /// supported way to drop the platform selection once the quote was taken.
  int _selectionEpoch = 0;

  /// Size of the laid-out content, captured at pointer-up. The box is already
  /// measured then, even inside a scroll view that hands out unbounded height —
  /// which is exactly the case where guessing a height made the pill unclickable.
  Size? _boxSize;

  void _onSelectionChanged(SelectedContent? content) {
    if (widget.onQuote == null) return;
    final text = content?.plainText.trim() ?? '';
    if (text.isEmpty) {
      if (_selected != null) {
        setState(() {
          _selected = null;
          _anchor = null;
        });
      }
      return;
    }
    if (_selected != text) setState(() => _selected = text);
  }

  void _trackPointer(PointerUpEvent event) {
    if (widget.onQuote == null) return;
    final box = context.findRenderObject() as RenderBox?;
    if (box == null || !box.hasSize) return;
    setState(() {
      _anchor = box.globalToLocal(event.position);
      _boxSize = box.size;
    });
  }

  void _quote() {
    final text = _selected;
    if (text == null || text.isEmpty) return;
    widget.onQuote?.call(text);
    setState(() {
      _selected = null;
      _anchor = null;
      _selectionEpoch++;
    });
  }

  @override
  Widget build(BuildContext context) {
    final body = PupuType.chat(context);
    final anchor = _anchor;
    final size = _boxSize ?? Size.zero;
    final left = anchor == null
        ? 0.0
        : anchor.dx.clamp(0.0, math.max(0.0, size.width - 56)).toDouble();
    // Prefer just under the selection; fall back to just above it when the
    // selection sits on the last line, where "below" would be outside the box.
    final top = anchor == null
        ? 0.0
        : (anchor.dy + 30 <= size.height
              ? anchor.dy + 8
              : (anchor.dy - 30)
                    .clamp(0.0, math.max(0.0, size.height - 26))
                    .toDouble());
    return Listener(
      onPointerUp: _trackPointer,
      child: Stack(
        // Everything the pill needs stays inside this box: a child painted past its
        // parent keeps being drawn but never receives a tap, and a chat message
        // gets unbounded height from its scroll view.
        clipBehavior: Clip.none,
        children: [
          SelectionArea(
            key: ValueKey(_selectionEpoch),
            onSelectionChanged: _onSelectionChanged,
            child: MarkdownBody(
              data: widget.data,
              selectable: false,
              builders: {'pre': _CodeBlockBuilder()},
              styleSheet: _sheetFor(Theme.of(context), body),
              imageBuilder: (uri, title, alt) =>
                  Text(alt ?? title ?? tr("图片"), style: body),
              onTapLink: (text, href, title) {
                final uri = Uri.tryParse(href ?? '');
                if (uri == null) return;
                // 应用自己的入口：设置模型表单这类「点了就在客户端里做事」的动作。
                // 它和外部链接走不同通道：打不开浏览器，也不该打——
                // 交给宿主自己处理，处理不了就什么都不发生。
                if (uri.scheme == 'pupu') {
                  widget.onOpenLink?.call(uri.toString());
                  return;
                }                if (['https', 'http'].contains(uri.scheme) &&
                    uri.host.isNotEmpty &&
                    uri.userInfo.isEmpty) {
                  widget.onOpenLink?.call(uri.toString());
                }
              },
            ),
          ),
          if (_selected != null && anchor != null)
            Positioned(
              left: left,
              top: top,
              child: _QuoteAffordance(onPressed: _quote),
            ),
        ],
      ),
    );
  }
}

/// The small "引用" pill that follows a text selection.
class _QuoteAffordance extends StatelessWidget {
  const _QuoteAffordance({required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => Material(
    color: PupuColors.of(context).panel,
    elevation: 2,
    borderRadius: BorderRadius.all(Radius.circular(10)),
    child: InkWell(
      borderRadius: BorderRadius.all(Radius.circular(10)),
      onTap: onPressed,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              tr("引用"),
              style: TextStyle(fontSize: 12, color: PupuColors.of(context).text),
            ),
          ],
        ),
      ),
    ),
  );
}
