import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:markdown/markdown.dart' as md;

import 'pupu_icon.dart';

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
          color: Color(0xFFF4F4F4),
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
              color: Color(0xFF292929),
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
          color: const Color(0xFF777777),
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
class MessageMarkdown extends StatelessWidget {
  const MessageMarkdown({super.key, required this.data, this.onOpenLink});

  final String data;
  final Future<void> Function(String url)? onOpenLink;

  @override
  Widget build(BuildContext context) {
    const body = TextStyle(
      fontSize: 14,
      height: 1.65,
      color: Color(0xFF292929),
    );
    return SelectionArea(
      child: MarkdownBody(
        data: data,
        selectable: false,
        builders: {'pre': _CodeBlockBuilder()},
        styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
          p: body,
          h1: body.copyWith(fontSize: 19, fontWeight: FontWeight.w600),
          h2: body.copyWith(fontSize: 17, fontWeight: FontWeight.w600),
          h3: body.copyWith(fontSize: 15, fontWeight: FontWeight.w600),
          listBullet: body,
          a: body.copyWith(
            color: const Color(0xFF2879AB),
            decoration: TextDecoration.underline,
          ),
          code: const TextStyle(
            fontFamily: 'monospace',
            fontSize: 12,
            color: Color(0xFF292929),
            backgroundColor: Color(0xFFF4F4F4),
          ),
          blockquote: body,
          blockquoteDecoration: const BoxDecoration(color: Color(0xFFF4F4F4)),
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
            onOpenLink?.call(uri.toString());
          }
        },
      ),
    );
  }
}
