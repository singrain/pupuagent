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
        decoration: const BoxDecoration(
          color: PupuColors.panel,
          borderRadius: BorderRadius.all(Radius.circular(8)),
        ),
        // Extra right padding keeps the first line clear of the copy button.
        padding: const EdgeInsets.fromLTRB(12, 10, 30, 10),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Text(
            widget.code,
            style: const TextStyle(
              fontFamily: 'monospace',
              fontSize: 12,
              color: PupuColors.text,
            ),
          ),
        ),
      ),
      Positioned(
        top: 2,
        right: 2,
        child: IconButton(
          tooltip: _copied ? '已复制' : '复制代码',
          onPressed: _copy,
          icon: PupuIcon(
            _copied ? PupuSymbol.check : PupuSymbol.copy,
            size: 13,
          ),
          color: PupuColors.secondary,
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
  String? _selected;
  Offset? _anchor;

  /// Bumping this rebuilds the [SelectionArea] with a new key, which is the only
  /// supported way to drop the platform selection once the quote was taken.
  int _selectionEpoch = 0;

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
    setState(() => _anchor = box.globalToLocal(event.position));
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
    const body = PupuType.chat;
    return LayoutBuilder(
      builder: (context, constraints) {
        final anchor = _anchor;
        return Listener(
          onPointerUp: _trackPointer,
          child: Stack(
            // The affordance may sit just past the last line; it still has to be
            // painted and hit-testable, so the stack must not clip and the button
            // is kept inside the widget's own box.
            clipBehavior: Clip.none,
            children: [
              SelectionArea(
                key: ValueKey(_selectionEpoch),
                onSelectionChanged: _onSelectionChanged,
                child: MarkdownBody(
                  data: widget.data,
                  selectable: false,
                  builders: {'pre': _CodeBlockBuilder()},
                  styleSheet: MarkdownStyleSheet.fromTheme(
                    Theme.of(context),
                  ).copyWith(
                    p: body,
                    h1: body.copyWith(fontSize: 19, fontWeight: FontWeight.w600),
                    h2: body.copyWith(fontSize: 17, fontWeight: FontWeight.w600),
                    h3: body.copyWith(fontSize: 15, fontWeight: FontWeight.w600),
                    listBullet: body,
                    a: body.copyWith(
                      color: PupuColors.accent,
                      decoration: TextDecoration.underline,
                    ),
                    code: const TextStyle(
                      fontFamily: 'monospace',
                      fontSize: 12,
                      color: PupuColors.text,
                      backgroundColor: PupuColors.panel,
                    ),
                    blockquote: body,
                    blockquoteDecoration: const BoxDecoration(
                      color: PupuColors.panel,
                    ),
                    blockSpacing: 10,
                  ),
                  imageBuilder: (uri, title, alt) =>
                      Text(alt ?? title ?? '图片', style: body),
                  onTapLink: (text, href, title) {
                    final uri = Uri.tryParse(href ?? '');
                    if (uri != null &&
                        ['https', 'http'].contains(uri.scheme) &&
                        uri.host.isNotEmpty &&
                        uri.userInfo.isEmpty) {
                      widget.onOpenLink?.call(uri.toString());
                    }
                  },
                ),
              ),
              if (_selected != null && anchor != null)
                Positioned(
                  // Kept inside the widget's own box: a child painted past its
                  // parent is visible with Clip.none but never receives a tap.
                  left: anchor.dx.clamp(
                    0.0,
                    math.max(0.0, constraints.maxWidth - 56),
                  ),
                  top: (anchor.dy + 8).clamp(
                    0.0,
                    math.max(
                      0.0,
                      (constraints.maxHeight.isFinite
                              ? constraints.maxHeight
                              : anchor.dy + 34) -
                          26,
                    ),
                  ),
                  child: _QuoteAffordance(onPressed: _quote),
                ),
            ],
          ),
        );
      },
    );
  }
}

/// The small "引用" pill that follows a text selection.
class _QuoteAffordance extends StatelessWidget {
  const _QuoteAffordance({required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => Material(
    color: PupuColors.panel,
    elevation: 2,
    borderRadius: const BorderRadius.all(Radius.circular(8)),
    child: InkWell(
      borderRadius: const BorderRadius.all(Radius.circular(8)),
      onTap: onPressed,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              '引用',
              style: TextStyle(fontSize: 12, color: PupuColors.text),
            ),
          ],
        ),
      ),
    ),
  );
}
