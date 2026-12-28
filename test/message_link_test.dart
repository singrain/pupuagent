import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/widgets/local_path_links.dart';
import 'package:pupu/widgets/message_markdown.dart';

void main() {
  test('pupu:// 是应用内动作，不是外部链接', () {
    // A wrong judgement means the click goes to the browser and nothing happens.
    expect(isInAppLink('pupu://model-setup'), isTrue);
    expect(isInAppLink('pupu://anything'), isTrue);
  });

  test('普通链接不被当成应用内动作', () {
    expect(isInAppLink('https://example.com'), isFalse);
    expect(isInAppLink('http://127.0.0.1:8080/x'), isFalse);
    expect(isInAppLink('mailto:a@b.c'), isFalse);
    expect(isInAppLink(''), isFalse);
    expect(isInAppLink('not a url'), isFalse);
  });

  test('大小写不同也算同一个 scheme', () {
    expect(isInAppLink('PUPU://model-setup'), isTrue);
  });

  test('本机绝对路径转成客户端链接，代码/已有链接/网址不动', () {
    const path = '/Users/a27/Downloads/pupu/12-25至12-27三包数据.xlsx';
    final linked = linkLocalPathsIn(
      '已生成 $path。\n\n`/tmp/code.txt`\n\n```\n/tmp/fence.txt\n```\n\n'
      '[文件](/tmp/existing.txt) 和/或 https://example.com/Users/a27/x\n\n路径 ~/Downloads/a.xlsx',
    );
    expect(linked, contains('[$path](pupu://local-path?path='));
    expect(linked, contains('[~/Downloads/a.xlsx](pupu://local-path?path='));
    expect(
      RegExp('pupu://local-path\\?path=').allMatches(linked).length,
      2,
    );
    expect(linked, contains('`/tmp/code.txt`'));
    expect(linked, contains('```\n/tmp/fence.txt\n```'));
    expect(linked, contains('[文件](/tmp/existing.txt)'));
    expect(linked, contains('和/或'));
    expect(linked, contains('https://example.com/Users/a27/x'));
  });

  test('Windows 客户端识别盘符本机路径，Mac 不误改 Windows 路径', () {
    const path = r'C:\Users\a27\Downloads\pupu\12-25至12-27三包数据.xlsx';
    final linked = linkLocalPathsIn('已生成 $path。', windows: true);
    expect(linked, contains('[$path](pupu://local-path?path='));
    final forward = linkLocalPathsIn('文件 C:/Users/a27/Downloads/report.xlsx', windows: true);
    expect(forward, contains('[C:/Users/a27/Downloads/report.xlsx](pupu://local-path?path='));
    expect(linkLocalPathsIn('已生成 $path。'), '已生成 $path。');
    expect(
      linkLocalPathsIn('`C:\\Temp\\a.txt` https://example.com/C:/x', windows: true),
      '`C:\\Temp\\a.txt` https://example.com/C:/x',
    );
  });

  testWidgets('Windows 客户端消息里的本机路径可以点击打开', (tester) async {
    const path = r'C:\Users\a27\Downloads\pupu\12-25至12-27三包数据.xlsx';
    final opened = <String>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MessageMarkdown(
            data: path,
            localPathLinks: true,
            windowsLocalPaths: true,
            onOpenLink: (url) async => opened.add(url),
          ),
        ),
      ),
    );
    expect(find.text(path), findsOneWidget);
    await tester.tap(find.text(path));
    await tester.pump();
    expect(opened, hasLength(1));
    final uri = Uri.parse(opened.single);
    expect(uri.scheme, 'pupu');
    expect(uri.host, 'local-path');
    expect(uri.queryParameters['path'], path);
  });

  testWidgets('客户端消息里的本机路径可以点击打开', (tester) async {
    const path = '/Users/a27/Downloads/pupu/12-25至12-27三包数据.xlsx';
    final opened = <String>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MessageMarkdown(
            data: path,
            localPathLinks: true,
            onOpenLink: (url) async => opened.add(url),
          ),
        ),
      ),
    );
    expect(find.text(path), findsOneWidget);
    await tester.tap(find.text(path));
    await tester.pump();
    expect(opened, hasLength(1));
    final uri = Uri.parse(opened.single);
    expect(uri.scheme, 'pupu');
    expect(uri.host, 'local-path');
    expect(uri.queryParameters['path'], path);
  });
}
