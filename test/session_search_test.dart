import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// 搜索分两截：标题在本地立刻出结果，正文要等后端把磁盘扫完。
/// 这两截都得看得见——只有标题的话，「我上次说过的那句话」就找不着；
/// 只有正文的话，改过名的会话要等两秒才出现，输入框看着像卡住了。
class _SearchBook extends CompanionHarness {
  _SearchBook({this.empty = false});

  final bool empty;
  final queries = <String>[];
  final opened = <String>[];

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory([
    CompanionSession(id: 'main', title: '主对话', isDefault: true),
    CompanionSession(id: 'a', title: '打水漂那件事'),
    CompanionSession(id: 'b', title: '买牛奶'),
  ], 'main');

  @override
  Future<CompanionSearchResult> searchSessions(String query) async {
    queries.add(query);
    if (empty) return CompanionSearchResult.empty;
    return const CompanionSearchResult([
      CompanionSearchHit(
        sessionId: 'a',
        title: '打水漂那件事',
        kind: 'chat',
        messageId: 'm-1',
        role: 'user',
        snippet: '今天把打水漂的物理参数调了一遍',
      ),
    ]);
  }

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    opened.add(id);
    return [CompanionMessage('user', '$id 里的话', id: 'm-$id')];
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_SearchBook> pumpApp(WidgetTester tester, {bool empty = false}) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setMode' || call.method == 'setRegions') {
            tester.view.physicalSize = const Size(1280, 900);
          }
          return null;
        });
    final harness = _SearchBook(empty: empty);
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.pump();
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    return harness;
  }

  Future<void> type(WidgetTester tester, String text) async {
    await tester.enterText(find.byKey(const ValueKey('session-search')), text);
    await tester.pump();
  }

  testWidgets('the magnifier opens a field, and a title match shows at once', (
    tester,
  ) async {
    final book = await pumpApp(tester);
    await tester.tap(find.byTooltip('搜会话'));
    await tester.pump();
    expect(find.text('搜标题或内容'), findsOneWidget);

    await type(tester, '打水漂');
    // 标题命中来自手里那份列表，不必等磁盘，所以这一次 pump 就该看见。
    expect(find.text('打水漂那件事'), findsOneWidget);
    expect(book.queries, isEmpty, reason: '打字当下还没有请求出去');
  });

  testWidgets('body hits arrive after the debounce and open the session', (
    tester,
  ) async {
    final book = await pumpApp(tester);
    await tester.tap(find.byTooltip('搜会话'));
    await tester.pump();
    await type(tester, '打水漂');
    await tester.pump(const Duration(milliseconds: 260));
    await tester.pump();
    expect(book.queries, ['打水漂']);
    expect(find.textContaining('物理参数'), findsOneWidget);

    await tester.tap(find.textContaining('物理参数'));
    await tester.pump();
    expect(book.opened.last, 'a');
    // 打开会话后搜索框收起，列表回到平时那份。
    expect(find.text('搜标题或内容'), findsNothing);
  });

  testWidgets('an empty answer says so instead of showing an empty column', (
    tester,
  ) async {
    await pumpApp(tester, empty: true);
    await tester.tap(find.byTooltip('搜会话'));
    await tester.pump();
    await type(tester, 'zzz');
    await tester.pump(const Duration(milliseconds: 260));
    await tester.pump();
    expect(find.text('没有找到相关的会话'), findsOneWidget);
  });

  testWidgets('closing the search puts the ordinary list back', (tester) async {
    await pumpApp(tester);
    await tester.tap(find.byTooltip('搜会话'));
    await tester.pump();
    await type(tester, '打水漂');
    expect(find.text('买牛奶'), findsNothing, reason: '结果列表替掉了整列');

    await tester.tap(find.byTooltip('收起搜索'));
    await tester.pump();
    expect(find.text('买牛奶'), findsOneWidget);
    expect(find.text('搜标题或内容'), findsNothing);
  });
}
