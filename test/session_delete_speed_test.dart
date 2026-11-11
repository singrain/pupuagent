import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'dart:async';
import 'dart:ui' show PointerDeviceKind;

/// 会话列表里有一个「大」会话（几千条），用来暴露「删一行却要等整段重读」。
class _DeleteHarness extends CompanionHarness {
  String active = 'current';
  final opened = <String>[];
  final deleted = <String>[];
  Completer<CompanionReply>? completer;
  /// 删除请求还卡着的时候，先让一次刷新把旧快照读进去。
  /// 真机上这就是「删了又出来了」：那次刷新发出得比删除早，拿的是行还在时的列表。
  Completer<void>? holdDelete;
  bool staleNextList = false;
  bool deleteStarted = false;

  @override
  Future<CompanionReply> respond(String message) {
    final pending = Completer<CompanionReply>();
    completer = pending;
    return pending.future;
  }

  final sessions = <CompanionSession>[
    const CompanionSession(id: 'current', title: '当前会话', isDefault: true),
    const CompanionSession(id: 'side', title: '旁支会话'),
  ];

  final messages = <String, List<CompanionMessage>>{
    'current': [
      ...List.generate(
        400,
        (index) => CompanionMessage('assistant', '较早消息 $index'),
      ),
      const CompanionMessage('user', '还在聊'),
      const CompanionMessage('assistant', '接着聊'),
    ],
    'side': [const CompanionMessage('assistant', '旁支的回复')],
  };

  @override
  Future<CompanionHistory> listSessions() async {
    if (staleNextList) {
      staleNextList = false;
      // 删之前的快照：被删的那一行还在。
      return CompanionHistory([
        ...sessions,
        const CompanionSession(id: 'side', title: '旁支会话'),
      ], active);
    }
    return CompanionHistory(sessions, active);
  }

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    opened.add(id);
    if (activate) active = id;
    return [...messages[id]!];
  }

  @override
  Future<CompanionHistory?> deleteSession(String id) async {
    deleteStarted = true;
    // 先让删除卡在半路，好让测试插一次旧快照刷新进去。
    final gate = holdDelete;
    if (gate != null) await gate.future;
    deleted.add(id);
    sessions.removeWhere((s) => s.id == id);
    messages.remove(id);
    // 和真后端一样，把删完之后的列表交回去。
    return CompanionHistory(sessions, active);
  }
}

Future<_DeleteHarness> _openLarge(WidgetTester tester) async {
  const desktop = MethodChannel('pupu/desktop');
  tester.view.physicalSize = const Size(380, 524);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(desktop, (call) async {
        if (call.method == 'setExpanded') {
          tester.view.physicalSize = call.arguments == true
              ? const Size(1000, 720)
              : const Size(380, 524);
        }
        return null;
      });
  addTearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });
  final harness = _DeleteHarness();
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  return harness;
}

Future<void> _hoverDelete(WidgetTester tester, int index) async {
  final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
  await mouse.addPointer(location: Offset.zero);
  addTearDown(mouse.removePointer);
  await mouse.moveTo(tester.getCenter(find.byTooltip('删除会话').at(index)));
  await tester.pump(const Duration(milliseconds: 200));
}

void main() {
  testWidgets('deleting another session does not reload the open one', (
    tester,
  ) async {
    final harness = await _openLarge(tester);
    harness.opened.clear();

    // 默认会话没有删除图标，列表里唯一那个就是「旁支会话」。
    await _hoverDelete(tester, 0);
    await tester.tap(find.byTooltip('删除会话').at(0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.deleted, ['side']);
    expect(find.text('旁支会话'), findsNothing);
    // 当前这段有 400 条，为了删一行把它从头再读一遍就是用户说的「等半天」。
    expect(
      harness.opened,
      isEmpty,
      reason: 'removing a row must not re-read the whole open session',
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('another session stays deletable while a turn is running', (
    tester,
  ) async {
    final harness = await _openLarge(tester);
    // respond 会返回一个不完成的 future，于是这一轮一直挂着，模拟「Pupu 正在干活」。

    await tester.enterText(find.byType(TextField), '跑个长任务');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();

    await _hoverDelete(tester, 0);
    await tester.tap(find.byTooltip('删除会话').at(0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(
      harness.deleted,
      ['side'],
      reason: 'work in progress only blocks deleting the session being worked on',
    );
    // 光调用了不够：那一行必须真的从侧栏上消失，否则看起来就是「点了没反应」。
    expect(
      find.text('旁支会话'),
      findsNothing,
      reason: 'the row has to leave the sidebar right away, not after a restart',
    );
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('loading history does not swallow a delete aimed at another row', (
    tester,
  ) async {
    // 装载历史时 _historyLoading 为真。它只该拦住「删当前这条」——那是要把脚下的
    // 对话抽走；删旁支只是从列表里拿掉一行，跟着被静默丢掉就成了「点了没反应」。
    final harness = await _openLarge(tester);
    harness.openSession('side');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    await _hoverDelete(tester, 0);
    await tester.tap(find.byTooltip('删除会话').at(0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(
      harness.deleted,
      ['side'],
      reason: 'a history load must not cancel a delete aimed at another row',
    );
    expect(find.text('旁支会话'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a refresh that started before the delete does not restore the row', (
    tester,
  ) async {
    // 真机上的「删了又出来了」：删除已经发出但还没落地，另一次刷新把行还在时的
    // 旧快照读了回来。侧栏应该以删除完成后后端确认的列表为准，不是那份旧快照。
    final harness = await _openLarge(tester);
    harness.holdDelete = Completer<void>();
    harness.staleNextList = true;

    await _hoverDelete(tester, 0);
    await tester.tap(find.byTooltip('删除会话').at(0));
    await tester.pump();

    // 删除还在半路：这时插一次刷新，让它拿旧快照（旁支会话仍在）写进侧栏。
    harness.onChannelSessions?.call();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.deleteStarted, true, reason: 'the tap has to reach deleteSession');

    harness.holdDelete!.complete();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.deleted, ['side']);
    expect(find.text('旁支会话'), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });
}
