import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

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
