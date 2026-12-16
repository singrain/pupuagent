import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'dart:async';
import 'dart:ui' show PointerDeviceKind;

/// One big session (thousands of messages) to expose deleting a row waiting for a full re-read.
class _DeleteHarness extends CompanionHarness {
  String active = 'current';
  final opened = <String>[];
  final deleted = <String>[];
  Completer<CompanionReply>? completer;
  /// While the delete is pending, let a refresh read the old snapshot:
  /// real-world delete-then-reappear.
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
      // Snapshot before delete: the row is still there.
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
    // Hold the delete half-way so a stale refresh can slip in.
    final gate = holdDelete;
    if (gate != null) await gate.future;
    deleted.add(id);
    sessions.removeWhere((s) => s.id == id);
    messages.remove(id);
    // Like the real backend, return the list after deletion.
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

    // The default session has no delete icon; the only other row is the side session.
    await _hoverDelete(tester, 0);
    await tester.tap(find.byTooltip('删除会话').at(0));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));

    expect(harness.deleted, ['side']);
    expect(find.text('旁支会话'), findsNothing);
    // The current session has 400 messages: re-reading all to delete one row is the slow wait users mention.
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
    // respond returns a never-completing future, keeping the turn busy.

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
    // Calling is not enough: the row must really vanish from the sidebar.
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
    // While history loads _historyLoading is true: it must block only deleting the
    // current session, not side ones.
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
    // Real-world delete-then-reappear: delete sent but not landed; a refresh brought
    // the old snapshot back.
    final harness = await _openLarge(tester);
    harness.holdDelete = Completer<void>();
    harness.staleNextList = true;

    await _hoverDelete(tester, 0);
    await tester.tap(find.byTooltip('删除会话').at(0));
    await tester.pump();

    // Delete still pending: let a refresh write the old snapshot into the sidebar.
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
