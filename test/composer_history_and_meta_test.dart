import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/pupu_icon.dart';
import 'package:pupu/ui/pupu_ui.dart';

/// A minimal conversation harness: real replies, a controllable message list and one
/// quick action, so the composer and the meta row can be driven exactly as the user does.
class _ComposerHarness extends CompanionHarness {
  List<CompanionMessage> messages = [];

  /// The other conversation, so browsing history can be checked for cross-session leaks.
  List<CompanionMessage> otherMessages = [];
  final List<String> sent = [];
  final List<List<CompanionAttachmentDraft>> staged = [];

  /// When set, leaveDetail waits here — the real one is awaited before the composer clears.
  Completer<void>? leaving;
  int detailExits = 0;
  int cancellations = 0;
  @override
  Future<void> cancel() async {
    cancellations++;
  }

  /// The chip row is driven by these, so a test can ask for the task entry by name.
  List<String> suggestionList = const ['休息一下'];

  /// Canned answers for the read-only task list. [taskUnsupported] makes this harness behave
  /// like a backend that has no such interface at all.
  List<CompanionTask> tasks = const [];
  int taskTotal = 0;
  int? taskNextOffset;
  bool taskUnsupported = false;
  Completer<CompanionTaskPage>? taskGate;
  final List<int> taskOffsets = [];

  @override
  List<String> get suggestions => suggestionList;

  @override
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async {
    taskOffsets.add(offset);
    final gate = taskGate;
    if (gate != null) return gate.future;
    if (taskUnsupported) throw UnimplementedError('list_tasks');
    return CompanionTaskPage(
      tasks: tasks,
      total: taskTotal == 0 ? tasks.length : taskTotal,
      nextOffset: taskNextOffset,
    );
  }

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'one', title: '会话 A'),
    CompanionSession(id: 'two', title: '当前会话', isDefault: true),
  ], 'two');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => id == 'one' ? otherMessages : messages;

  @override
  Future<void> leaveDetail() async {
    detailExits++;
    final gate = leaving;
    if (gate != null) await gate.future;
  }

  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async => [
    CompanionAttachmentDraft(
      name: '样张.txt',
      mime: 'text/plain',
      bytesBase64: 'AAA',
    ),
  ];

  @override
  void stageAttachments(List<CompanionAttachmentDraft> drafts) =>
      staged.add(drafts);

  @override
  Future<CompanionReply> respond(String message) async {
    sent.add(message);
    // Keep what was sent, the way a real session does: the view re-reads the conversation
    // after a turn, so a harness that forgot it would make the history look empty even
    // though the message really went out.
    messages = [
      ...messages,
      CompanionMessage('user', message),
      CompanionMessage('assistant', '好的', at: DateTime.now()),
    ];
    return const CompanionReply('好的', PupuMood.idle);
  }
}

Future<_ComposerHarness> _openCard(
  WidgetTester tester, {
  List<CompanionMessage> messages = const [],
  List<String> suggestions = const ['休息一下'],
}) async {
  tester.view.physicalSize = const Size(380, 524);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final harness = _ComposerHarness()
    ..messages = List.of(messages)
    ..suggestionList = suggestions;
  // Same route the rename/meta test takes into the large window: the native side answers
  // setExpanded and the test drives the view size from that call.
  const desktop = MethodChannel('pupu/desktop');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(desktop, (call) async {
        if (call.method == 'setExpanded') {
          tester.view.physicalSize = call.arguments == true
              ? const Size(1000, 720)
              : const Size(380, 524);
        }
        return null;
      });
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null),
  );
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  await tester.tap(find.byTooltip('展开窗口'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  return harness;
}

/// Opens the card and stays in the small window: the quick actions render in both window
/// modes, so this is a real path to the task page.
Future<_ComposerHarness> _openSmall(
  WidgetTester tester, {
  List<String> suggestions = const ['休息一下'],
  List<String>? calls,
}) async {
  tester.view.physicalSize = const Size(380, 524);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final harness = _ComposerHarness()..suggestionList = suggestions;
  const desktop = MethodChannel('pupu/desktop');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(desktop, (call) async {
        calls?.add(call.method);
        if (call.method == 'settlePet') return {'side': 'right'};
        return null;
      });
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null),
  );
  await tester.pumpWidget(PupuApp(harness: harness));
  await tester.tapAt(const Offset(190, 464));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 240));
  return harness;
}

String _two(int value) => value.toString().padLeft(2, '0');

String _clock(DateTime at) => '${_two(at.hour)}:${_two(at.minute)}';

String _draft(WidgetTester tester) =>
    tester.widget<TextField>(find.byType(TextField)).controller!.text;

void main() {
  testWidgets('message times say which day they belong to', (tester) async {
    final now = DateTime.now();
    final today = now.subtract(const Duration(minutes: 5));
    final yesterday = now.subtract(const Duration(days: 1));
    // Three days back crosses a possible month boundary, so compute the label the same
    // way a reader would: month/day plus the clock.
    final older = now.subtract(const Duration(days: 3));
    await _openCard(
      tester,
      messages: [
        CompanionMessage('assistant', '今天的', at: today),
        CompanionMessage('assistant', '昨天的', at: yesterday),
        CompanionMessage('assistant', '更早的', at: older),
      ],
    );

    expect(find.text(_clock(today)), findsOneWidget);
    expect(find.text('昨天 ${_clock(yesterday)}'), findsOneWidget);
    expect(
      find.text('${older.month}/${older.day} ${_clock(older)}'),
      findsOneWidget,
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('up and down recall recently sent messages', (tester) async {
    final harness = await _openCard(tester);
    for (final text in ['第一条', '第二条']) {
      await tester.enterText(find.byType(TextField), text);
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
    }
    expect(harness.sent, ['第一条', '第二条']);

    await tester.showKeyboard(find.byType(TextField));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
    await tester.pump();
    expect(_draft(tester), '第二条');
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
    await tester.pump();
    expect(_draft(tester), '第一条');
    // Past the oldest entry the composer goes back to what was there before browsing.
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
    await tester.pump();
    expect(_draft(tester), '第一条');
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    expect(_draft(tester), '第二条');
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    expect(_draft(tester), '');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('resting from the large window collapses it instead of sending a message', (
    tester,
  ) async {
    final harness = await _openCard(tester);
    expect(find.byTooltip('回到桌面'), findsOneWidget, reason: 'precondition: large window');
    await tester.tap(find.text('休息一下'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(
      harness.sent,
      isNot(contains('休息一下')),
      reason: '收窗口不是发一句话',
    );
    expect(find.byTooltip('回到桌面'), findsNothing, reason: '窗口应该回到小形态');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a quick action does not wipe an unsent draft', (tester) async {
    final calls = <String>[];
    final harness = await _openSmall(tester, calls: calls);
    // Rest in the card collapses chat without sending; the check: draft survives the collapse.
    await tester.enterText(find.byType(TextField), '还没写完的话');
    await tester.pump();
    await tester.tap(find.text('休息一下'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    // After collapse it snaps to the edge: native restores position on chat:false.
    expect(calls, contains('settlePet'), reason: '收起后应该请求贴边');
    expect(
      harness.sent,
      isNot(contains('休息一下')),
      reason: '收起聊天不是发一句话',
    );
    // After collapse the composer is off-tree; the draft shows on reopen.
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    expect(_draft(tester), '还没写完的话');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('history browsing does not leak across sessions', (tester) async {
    final harness = await _openCard(
      tester,
      messages: [CompanionMessage('user', '当前会话里发过的话', at: DateTime.now())],
    );
    harness.otherMessages = [
      CompanionMessage('user', '另一个会话里的话', at: DateTime.now()),
    ];
    await tester.showKeyboard(find.byType(TextField));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
    await tester.pump();
    expect(_draft(tester), '当前会话里发过的话');

    // Switching away is a programmatic write to the composer, so browsing has to end here.
    await tester.tap(find.text('会话 A'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.showKeyboard(find.byType(TextField));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
    await tester.pump();
    expect(_draft(tester), '另一个会话里的话');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('sending while browsing restarts from the newest message', (
    tester,
  ) async {
    final harness = await _openCard(tester);
    for (final text in ['第一条', '第二条']) {
      await tester.enterText(find.byType(TextField), text);
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
    }
    await tester.showKeyboard(find.byType(TextField));
    // Walk to the oldest entry, then send it: the stale index would otherwise look like the
    // oldest entry is still current, and the next ↑ would do nothing at all.
    for (var i = 0; i < 2; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
      await tester.pump();
    }
    expect(_draft(tester), '第一条');
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(harness.sent.last, '第一条');
    expect(_draft(tester), '');

    await tester.showKeyboard(find.byType(TextField));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
    await tester.pump();
    expect(_draft(tester), '第一条');
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a quick action keeps the draft and the staged file while a detail page closes',
    (tester) async {
      // Use a shortcut that still goes through send: don't write the composer
      // before the detail page closes. Rest no longer sends.
      final harness = await _openCard(tester, suggestions: const ['打个招呼']);
      // Entering a detail page is the path that awaits leaveDetail before touching the composer.
      await tester.enterText(find.byType(TextField), '授权文件夹');
      await tester.tap(find.byTooltip('发送'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(harness.sent, contains('授权文件夹'));

      await tester.tap(find.byTooltip('添加图片或文件'));
      await tester.pump();
      expect(find.text('样张.txt'), findsOneWidget);

      await tester.enterText(find.byType(TextField), '还没写完的话');
      final controller = tester
          .widget<TextField>(find.byType(TextField))
          .controller!;
      controller.selection = const TextSelection.collapsed(offset: 2);
      await tester.pump();

      // Hold the detail page open, then fire the quick action into that window.
      harness.leaving = Completer<void>();
      harness.staged.clear();
      await tester.tap(find.text('打个招呼'));
      await tester.pump();
      expect(
        harness.sent,
        isNot(contains('打个招呼')),
        reason: 'the detail page has not closed yet',
      );

      harness.leaving!.complete();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(harness.sent, contains('打个招呼'));
      expect(controller.text, '还没写完的话');
      expect(controller.selection, const TextSelection.collapsed(offset: 2));
      expect(
        find.text('样张.txt'),
        findsOneWidget,
        reason: 'the staged file belongs to the draft, not to the quick action',
      );
      expect(
        harness.staged.every((drafts) => drafts.isEmpty),
        isTrue,
        reason: 'a quick action must not carry the draft attachments',
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'the task entry reads the structured list instead of asking the model',
    (tester) async {
      final harness = await _openCard(tester, suggestions: const ['查看任务']);
      harness.tasks = [
        CompanionTask(
          id: 'a',
          kind: 'reminder',
          title: '喝水',
          status: 'running',
          dueAt: DateTime.now().add(const Duration(minutes: 10)),
        ),
        CompanionTask(
          id: 'b',
          kind: 'action',
          title: '收拾房间',
          status: 'pending',
          attempts: 2,
        ),
        CompanionTask(
          id: 'c',
          title: '旧任务',
          status: 'failed',
          result: '连接失败',
          resultTruncated: true,
        ),
      ];
      harness.taskTotal = 3;
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      // The whole point of the structured entry: the model is never asked to describe the list.
      expect(harness.sent, isEmpty);
      expect(harness.taskOffsets, [0]);
      expect(find.text('运行中 · 1'), findsOneWidget);
      expect(find.text('待执行 · 1'), findsOneWidget);
      expect(find.text('已结束 · 1'), findsOneWidget);
      expect(find.text('旧任务'), findsNothing);
      await tester.tap(find.text('已结束 · 1'));
      await tester.pump();
      expect(find.text('喝水'), findsOneWidget);
      expect(find.textContaining('尝试 2 次'), findsOneWidget);
      expect(find.text('连接失败…（已截断）'), findsOneWidget);
      expect(find.text('共 3 条'), findsOneWidget);
      // scope 'current' still holds finished tasks; only the archive is left out.
      expect(find.textContaining('不含归档记录'), findsOneWidget);
    },
  );

  testWidgets(
    'an unknown status and a missing attempt count are not invented',
    (tester) async {
      final harness = await _openCard(tester, suggestions: const ['查看任务']);
      harness.tasks = [
        const CompanionTask(id: 'x', title: '奇怪的任务', status: 'pausedSoon'),
      ];
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.text('未知：pausedSoon'), findsOneWidget);
      expect(find.textContaining('尝试'), findsNothing);
    },
  );

  testWidgets('opening the task page keeps the draft and starts no turn', (
    tester,
  ) async {
    final harness = await _openCard(tester, suggestions: const ['查看任务']);
    await tester.enterText(find.byType(TextField), '还没发出去的草稿');
    await tester.pump();
    await tester.tap(find.text('查看任务'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.byType(TextField), findsNothing);
    expect(find.byKey(const ValueKey('quick-actions')), findsNothing);
    await tester.tap(find.byTooltip('返回聊天'));
    await tester.pump();
    expect(_draft(tester), '还没发出去的草稿');
    expect(harness.sent, isEmpty);
    expect(harness.leaving, isNull);
  });

  testWidgets(
    'a backend without the interface says so instead of showing an empty list',
    (tester) async {
      final harness = await _openCard(tester, suggestions: const ['查看任务']);
      harness.taskUnsupported = true;
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(find.textContaining('还没接通'), findsOneWidget);
      expect(find.textContaining('当前没有定时任务'), findsNothing);
    },
  );

  testWidgets('loading more merges overlapping pages by id', (tester) async {
    final harness = await _openCard(tester, suggestions: const ['查看任务']);
    harness.tasks = [
      const CompanionTask(id: 'a', title: '第一页任务', status: 'pending'),
    ];
    harness.taskTotal = 3;
    harness.taskNextOffset = 1;
    await tester.tap(find.text('查看任务'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(harness.taskOffsets, [0]);
    // The live set shifted between pages: 'a' comes back on page two and must not be doubled.
    harness.tasks = [
      const CompanionTask(id: 'a', title: '第一页任务', status: 'pending'),
      const CompanionTask(id: 'b', title: '第二页任务', status: 'pending'),
    ];
    harness.taskTotal = 2;
    harness.taskNextOffset = null;
    await tester.tap(find.text('加载更多'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(harness.taskOffsets, [0, 1]);
    expect(find.text('第一页任务'), findsOneWidget);
    expect(find.text('第二页任务'), findsOneWidget);
  });

  testWidgets(
    'reopening tasks during a slow read starts fresh and discards the old answer',
    (tester) async {
      final harness = await _openCard(tester, suggestions: const ['查看任务']);
      final slow = Completer<CompanionTaskPage>();
      harness.taskGate = slow;
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      expect(find.text('正在读取任务列表…'), findsOneWidget);
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      harness.taskGate = null;
      harness.tasks = [
        const CompanionTask(id: 'fresh', title: '新列表', status: 'pending'),
      ];
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      expect(harness.taskOffsets, [0, 0]);
      expect(find.text('新列表'), findsOneWidget);
      slow.complete(
        const CompanionTaskPage(
          tasks: [CompanionTask(id: 'stale', title: '过期列表')],
        ),
      );
      await tester.pump();
      expect(find.text('新列表'), findsOneWidget);
      expect(find.text('过期列表'), findsNothing);
    },
  );

  testWidgets(
    'task page stays independent from incoming conversation events and returns without cancelling',
    (tester) async {
      final harness = await _openCard(tester, suggestions: const ['查看任务']);
      harness.tasks = [
        const CompanionTask(id: 'active', title: '待办卡片', status: 'pending'),
      ];
      await tester.enterText(find.byType(TextField), '保留草稿');
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      expect(find.byType(TextField), findsNothing);
      expect(find.byKey(const ValueKey('quick-actions')), findsNothing);
      void emit(String phase, String text) => harness.onCollaboration!(
        CompanionCollaboration(
          id: 'incoming',
          sessionId: 'two',
          phase: phase,
          text: text,
        ),
      );
      emit('start', '我是 Codex。');
      emit('delta', '后台新回复');
      await tester.pump();
      expect(find.text('待办卡片'), findsOneWidget);
      expect(find.textContaining('我是 Codex'), findsNothing);
      expect(find.textContaining('后台新回复'), findsNothing);
      emit('done', '后台新回复');
      await tester.pump();
      expect(find.text('待办卡片'), findsOneWidget);
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      expect(find.textContaining('后台新回复'), findsWidgets);
      expect(_draft(tester), '保留草稿');
      expect(harness.cancellations, 0);
      expect(harness.detailExits, 0);
      expect(harness.sent, isEmpty);
    },
  );

  testWidgets(
    'the collapsed task page closes with the same x as the other pages',
    (tester) async {
      final harness = await _openSmall(tester, suggestions: const ['查看任务']);
      harness.tasks = [
        const CompanionTask(id: 'a', title: '一条任务', status: 'pending'),
      ];
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      final close = tester.widget<IconButton>(
        find.ancestor(
          of: find.byTooltip('返回聊天'),
          matching: find.byType(IconButton),
        ),
      );
      // The task page used to draw a back arrow here while every other page drew a ×.
      expect((close.icon as PupuIcon).symbol, PupuSymbol.close);
    },
  );

  testWidgets('every task group header stays in the left column', (
    tester,
  ) async {
    final harness = await _openCard(tester, suggestions: const ['查看任务']);
    harness.tasks = [
      const CompanionTask(id: 'p', title: '待办的事', status: 'pending'),
      const CompanionTask(id: 'f', title: '结束的事', status: 'completed'),
    ];
    await tester.tap(find.text('查看任务'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    final pendingLeft = tester.getTopLeft(find.text('待执行 · 1')).dx;
    final finishedLeft = tester.getTopLeft(find.text('已结束 · 1')).dx;
    // The finished header is a toggle, so it starts after its chevron; it must still sit in
    // the same left-aligned column instead of centring itself across the panel.
    expect(finishedLeft, greaterThan(pendingLeft));
    expect(finishedLeft - pendingLeft, lessThan(40));
  });

  testWidgets('every sidebar row uses one hover tint', (tester) async {
    await _openCard(tester);
    ListTile tileWith(String text) => tester.widget<ListTile>(
      find.ancestor(of: find.text(text), matching: find.byType(ListTile)),
    );
    // Session and settings rows must use the same design token, even when its tint changes.
    final tints = {tileWith('默认会话').hoverColor, tileWith('设置').hoverColor};
    expect(tints, {PupuColors.light.hover});
    await tester.pumpWidget(const SizedBox());
  });

  test('the day label counts calendar days, not 24-hour blocks', () {
    // Run under TZ=America/New_York: 2026-03-09 is the spring-forward day, so those two local
    // midnights are 23 hours apart and difference().inDays truncates them to 0 days.
    final spring = DateTime(2026, 3, 9, 12);
    expect(companionTimeLabel(DateTime(2026, 3, 9, 9), now: spring), '09:00');
    expect(
      companionTimeLabel(DateTime(2026, 3, 8, 22), now: spring),
      '昨天 22:00',
    );
    expect(
      companionTimeLabel(DateTime(2026, 3, 7, 22), now: spring),
      '3/7 22:00',
    );
    // Fall-back day is 25 hours, where the same truncation also lands one day out.
    final fall = DateTime(2026, 11, 2, 12);
    expect(
      companionTimeLabel(DateTime(2026, 11, 1, 23), now: fall),
      '昨天 23:00',
    );
    // A UTC timestamp still shows the local clock and the local day; asserting against the same
    // instant converted locally keeps the check independent of the machine's zone.
    final utc = DateTime.utc(2026, 3, 9, 2, 5);
    expect(
      companionTimeLabel(utc, now: spring),
      companionTimeLabel(utc.toLocal(), now: spring),
    );
  });
}
