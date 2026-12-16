import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';

/// Pinning only moves: a row pinned by right click goes first, unpinning restores
/// the order.
class _PinBook extends CompanionHarness {
  _PinBook({Set<String>? pinned}) : pinned = pinned ?? <String>{};

  final Set<String> pinned;
  final calls = <String>[];

  String _order(String id) => pinned.contains(id) ? '0' : '1';

  List<CompanionSession> get _sessions {
    final all = [
      for (final entry in {'main': '主对话', 'a': '第一条', 'b': '第二条'}.entries)
        CompanionSession(
          id: entry.key,
          title: entry.value,
          isDefault: entry.key == 'main',
          pinned: pinned.contains(entry.key),
        ),
    ];
    // Same order as the backend: pinned first, main first among the rest, stable within groups.
    all.sort((x, y) {
      final byPin = _order(x.id).compareTo(_order(y.id));
      if (byPin != 0) return byPin;
      return (y.isDefault ? 1 : 0) - (x.isDefault ? 1 : 0);
    });
    return all;
  }

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  Future<CompanionHistory> listSessions() async =>
      CompanionHistory(_sessions, 'main');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => [CompanionMessage('user', '$id 里的话', id: 'm-$id')];

  @override
  Future<void> setPinned(String id, bool value) async {
    calls.add('$id:$value');
    if (value) {
      pinned.add(id);
    } else {
      pinned.remove(id);
    }
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_PinBook> pumpApp(WidgetTester tester, {Set<String>? pinned}) async {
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
    final harness = _PinBook(pinned: pinned);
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

  Future<void> openRowMenu(WidgetTester tester, String title) async {
    await tester.tap(find.text(title), buttons: kSecondaryButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
  }

  testWidgets('the row menu pins a conversation to the top', (tester) async {
    final harness = await pumpApp(tester);

    await openRowMenu(tester, '第二条');
    final unpinItem = find.widgetWithText(PopupMenuItem<String>, '取消置顶');
    expect(unpinItem, findsNothing, reason: '还没钉，只有置顶');
    await tester.tap(find.widgetWithText(PopupMenuItem<String>, '置顶'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.calls, ['b:true']);
    expect(
      tester.getTopLeft(find.text('第二条')).dy <
          tester.getTopLeft(find.text('主对话')).dy,
      isTrue,
      reason: '置顶的一行要排到主会话前面',
    );
    expect(find.text('置顶'), findsOneWidget, reason: '行上要看得出来它被钉住了');
  });

  testWidgets('an already pinned row offers to unpin', (tester) async {
    final harness = await pumpApp(tester, pinned: {'b'});

    await openRowMenu(tester, '第二条');
    expect(
      find.widgetWithText(PopupMenuItem<String>, '置顶'),
      findsNothing,
      reason: '已经钉住了，菜单里只剩取消',
    );
    await tester.tap(find.widgetWithText(PopupMenuItem<String>, '取消置顶'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(harness.calls, ['b:false']);
    expect(
      tester.getTopLeft(find.text('第二条')).dy >
          tester.getTopLeft(find.text('主对话')).dy,
      isTrue,
      reason: '拿下来之后回到原位',
    );
  });
}
