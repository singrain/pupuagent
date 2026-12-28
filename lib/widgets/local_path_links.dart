/// Turns absolute desktop paths in assistant Markdown into `pupu://local-path` links.
///
/// Mac treats absolute `/...` and `~/...` paths as files. Windows additionally
/// recognizes drive-qualified paths such as `C:\Users\...` when [windows] is true.
/// Remote web and Linux have their own renderers; paths inside code spans,
/// existing Markdown links and URLs are left untouched.
String linkLocalPathsIn(String markdown, {bool windows = false}) {
  if (!markdown.contains('/') && !(windows && markdown.contains('\\'))) {
    return markdown;
  }
  final output = <String>[];
  String? fence;
  for (final line in markdown.split('\n')) {
    final marker = RegExp(r'^(```+|~~~+)').firstMatch(line.trimLeft());
    if (marker != null) {
      final run = marker.group(1)!;
      if (fence == null) {
        fence = run;
      } else if (run[0] == fence[0] && run.length >= fence.length) {
        fence = null;
      }
      output.add(line);
      continue;
    }
    output.add(fence == null ? _linkLine(line, windows) : line);
  }
  return output.join('\n');
}

final _markdownLink = RegExp(r'!?\[[^\]]*\]\([^)]*\)');
final _unixPathToken = RegExp(
  r'''https?://[^\s<>()]+|~?/(?:[^\s/<>"'`|?*()\[\]{}，。；：！？、]+/)*[^\s/<>"'`|?*()\[\]{}，。；：！？、]+''',
);
final _windowsPathToken = RegExp(
  r'''https?://[^\s<>()]+|[A-Za-z]:[\\/](?:[^\s<>"'`|?*()\[\]{}，。；：！？、\\/]+[\\/])*[^\s<>"'`|?*()\[\]{}，。；：！？、\\/]+''',
);
final _trailingPunctuation = RegExp(r'[.,;:!?]+$');

String _linkLine(String line, bool windows) {
  if (!line.contains('/') && !(windows && line.contains('\\'))) return line;
  final output = StringBuffer();
  var cursor = 0;
  var index = 0;
  String? openTicks;
  while (index < line.length) {
    if (line.codeUnitAt(index) != 0x60) {
      index += 1;
      continue;
    }
    var end = index;
    while (end < line.length && line.codeUnitAt(end) == 0x60) {
      end += 1;
    }
    final ticks = line.substring(index, end);
    if (openTicks == null) {
      output.write(_linkOutsideMarkdownLinks(line.substring(cursor, index), windows));
      openTicks = ticks;
      cursor = index;
    } else if (ticks.length == openTicks.length) {
      output.write(line.substring(cursor, end));
      cursor = end;
      openTicks = null;
    }
    index = end;
  }
  if (openTicks == null) {
    output.write(_linkOutsideMarkdownLinks(line.substring(cursor), windows));
  } else {
    output.write(line.substring(cursor));
  }
  return output.toString();
}

String _linkOutsideMarkdownLinks(String text, bool windows) {
  if (!text.contains('/') && !(windows && text.contains('\\'))) return text;
  final output = StringBuffer();
  var cursor = 0;
  for (final match in _markdownLink.allMatches(text)) {
    output.write(_linkPaths(text.substring(cursor, match.start), windows));
    output.write(match.group(0)!);
    cursor = match.end;
  }
  output.write(_linkPaths(text.substring(cursor), windows));
  return output.toString();
}

bool _isPathBoundary(int codeUnit) {
  if (codeUnit > 0x7f) return true;
  final char = String.fromCharCode(codeUnit);
  if (char == '\\') return false;
  return !RegExp(r'[A-Za-z0-9/._~:@-]').hasMatch(char);
}

String _linkPaths(String text, bool windows) {
  if (!text.contains('/') && !(windows && text.contains('\\'))) return text;
  final pattern = windows ? _windowsPathToken : _unixPathToken;
  return text.replaceAllMapped(pattern, (match) {
    final raw = match.group(0)!;
    if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
    if (match.start > 0 &&
        !_isPathBoundary(text.codeUnitAt(match.start - 1))) {
      return raw;
    }
    var path = raw;
    var suffix = '';
    final punctuation = _trailingPunctuation.firstMatch(path);
    if (punctuation != null) {
      suffix = punctuation.group(0)!;
      path = path.substring(0, punctuation.start);
    }
    if (windows) {
      if (!RegExp(r'^[A-Za-z]:[\\/]').hasMatch(path) || path.length < 4) {
        return raw;
      }
    } else {
      final segments = path.split('/').where((part) => part.isNotEmpty).length;
      // Avoid treating prose slashes such as "和/或" as paths.
      if (path.length < 3 || segments < 2) return raw;
    }
    final href = Uri(
      scheme: 'pupu',
      host: 'local-path',
      queryParameters: {'path': path},
    ).toString();
    return '[$path]($href)$suffix';
  });
}
