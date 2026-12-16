import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/main.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/pupu/pupu_painter.dart';
import 'package:pupu/pupu/pupu_wordmark.dart';

void main() {
  testWidgets(
    'cold start loads old history when expanded during a running turn',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (call) async {
            if (call.method == 'setExpanded') {
              tester.view.physicalSize = const Size(1000, 720);
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );
      final harness = _StreamingHarness()..active = 'one';
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.enterText(find.byType(TextField), '继续本轮任务');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      expect(find.text('第一段回复', findRichText: true), findsOneWidget);
      expect(find.text('继续本轮任务', findRichText: true), findsOneWidget);
      harness.onPartial?.call('实时输出保留');
      await tester.pump();
      expect(find.text('实时输出保留', findRichText: true), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'a sidebar-only refresh during the first load does not throw the transcript away',
    (tester) async {
      // Real case: full load got 300 rows, then onChannelSessions bumped the revision;
      // the load was dropped as stale and the UI stayed on the greeting.
      tester.view.physicalSize = const Size(1000, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (call) async {
            if (call.method == 'getDisplaySettings') {
              return {'expanded': true, 'shortcut': 'control', 'longPress': true};
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );
      final harness = _HistoryHarness()..active = 'two';
      final gate = Completer<void>();
      harness.gate = gate;
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.pump();
      // The full load is stuck in listSessions while the sidebar refresh slips in.
      harness.onChannelSessions?.call();
      await tester.pump();
      gate.complete();
      harness.gate = null;
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(
        find.text('第二段回复', findRichText: true),
        findsOneWidget,
        reason: '侧栏刷新不能把正在进行的完整加载踢掉',
      );
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'expanded mode browses sessions, continues a chat and keeps Pupu',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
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
      final harness = _HistoryHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      expect(find.text('一起聊过的'), findsOneWidget);
      // The monochrome icon remains, just no longer follows task activity.
      final mark = tester.widget<CustomPaint>(
        find.byWidgetPredicate(
            (w) => w is CustomPaint && w.painter is PupuPainter),
      );
      expect((mark.painter! as PupuPainter).tint, isNotNull);
      final markRect = tester.getRect(
        find.byWidgetPredicate(
            (w) => w is CustomPaint && w.painter is PupuPainter),
      );
      final titleRect = tester.getRect(find.byType(PupuWordmark));
      expect(markRect.right, lessThan(titleRect.left));
      expect(find.text('我在这里，慢慢来。'), findsNothing);
      // The version line is gone, so the composer must keep its bottom padding.
      final inputRect = tester.getRect(find.byType(TextField));
      expect(tester.view.physicalSize.height - inputRect.bottom, greaterThan(12));
      expect(find.text('第二段回复'), findsOneWidget);
      await tester.tap(find.text('旧会话'));
      await tester.pump();
      expect(harness.active, 'one');
      expect(find.text('第一段回复'), findsOneWidget);
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: Offset.zero);
      addTearDown(mouse.removePointer);
      await _hoverDelete(tester, mouse, 0);
      await tester.tap(find.byTooltip('删除会话').first);
      await tester.pump();
      expect(harness.active, 'two');
      expect(find.text('旧会话'), findsNothing);
      expect(find.textContaining('会话已隐藏'), findsOneWidget);
      await tester.pump(const Duration(milliseconds: 300));
      await tester.tap(find.text('撤销'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.text('旧会话'), findsOneWidget);
      await tester.tap(find.text('旧会话'));
      await tester.pump();
      await tester.enterText(find.byType(TextField), '继续第一段');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      expect(harness.lastSession, 'one');
      expect(find.text('新的回复'), findsOneWidget);
      await _hoverDelete(tester, mouse, 0);
      await tester.tap(find.byTooltip('删除会话').first);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.textContaining('会话已隐藏'), findsOneWidget);
      // This toast has Undo: _toast duration is 6 seconds (actions or long text).
      await tester.pump(const Duration(seconds: 6));
      await tester.pump(const Duration(milliseconds: 300));
      expect(find.textContaining('会话已隐藏'), findsNothing);
      expect(find.text('撤销'), findsNothing);
      // Task records live on the Tasks page, not repeated in the sidebar.
      expect(find.text('任务记录样本'), findsNothing);
      await tester.tap(find.text('查看任务'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.tap(find.text('已结束 · 1'));
      await tester.pump();
      expect(find.text('任务记录样本'), findsOneWidget);
      expect(find.text('后台任务结果'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);
      expect(harness.openedSessions, isNot(contains('task')));
      expect(harness.active, 'two');
      await tester.tap(find.text('新对话'));
      await tester.pump();
      expect(harness.active, 'new');
      expect(tester.widget<TextField>(find.byType(TextField)).enabled, true);
      expect(find.text('新对话开始啦，想聊什么？'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.tap(find.byTooltip('回到桌面'));
      await tester.pump();
      expect(find.text('一起聊过的'), findsNothing);
      expect(find.byTooltip('展开窗口'), findsOneWidget);
      expect(find.byType(TextField), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'busy turn permits history browsing without activation or streamed text leaks',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      const desktop = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (call) async {
            if (call.method == 'setExpanded') {
              tester.view.physicalSize = const Size(1000, 720);
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(desktop, null),
      );
      final harness = _StreamingHarness()..active = 'one';
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.enterText(find.byType(TextField), '长任务');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      await tester.enterText(find.byType(TextField), '原会话草稿');
      await tester.tap(find.text('当前会话'));
      await tester.pump();
      expect(harness.active, 'one');
      expect(tester.widget<TextField>(find.byType(TextField)).enabled, false);
      harness.onPartial?.call('原会话的实时内容');
      await tester.pump();
      expect(find.text('原会话的实时内容', findRichText: true), findsNothing);
      await tester.tap(find.text('旧会话'));
      await tester.pump();
      expect(find.text('原会话的实时内容', findRichText: true), findsOneWidget);
      await tester.tap(find.text('当前会话'));
      await tester.pump();
      harness.pending.complete(const CompanionReply('任务完成', PupuMood.happy));
      await tester.pump();
      await tester.pump();
      expect(harness.active, 'two');
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '',
      );
      expect(tester.widget<TextField>(find.byType(TextField)).enabled, true);
      expect(find.text('任务完成', findRichText: true), findsNothing);
      await tester.tap(find.text('旧会话'));
      await tester.pump();
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '原会话草稿',
      );
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets('completed assistant steps remain visible during a long task', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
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
    final harness = _StreamingHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.enterText(find.byType(TextField), '长任务');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    harness.onPartial?.call('正在检查');
    await tester.pump();
    expect(find.text('正在检查', findRichText: true), findsOneWidget);
    harness.onAssistantMessage?.call('第一步完成');
    await tester.pump();
    expect(find.text('第一步完成', findRichText: true), findsOneWidget);
    harness.onPartial?.call('第二步执行中');
    await tester.pump();
    expect(find.text('第二步执行中', findRichText: true), findsOneWidget);
    expect(find.text('第一步完成', findRichText: true), findsOneWidget);
    await tester.pump(const Duration(seconds: 120));
    expect(find.text('第一步完成', findRichText: true), findsOneWidget);
    harness.messages['two']!.addAll([
      const CompanionMessage('user', '长任务'),
      const CompanionMessage('assistant', '第一步完成'),
      const CompanionMessage('assistant', '全部完成'),
    ]);
    harness.onAssistantMessage?.call('全部完成');
    harness.pending.complete(const CompanionReply('全部完成', PupuMood.idle));
    await tester.pump();
    await tester.pump();
    expect(find.text('全部完成', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'the delete control waits for hover and cannot be hit while hidden',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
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
      final harness = _HistoryHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.tap(find.byTooltip('展开窗口'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      final title = find.text('旧会话');
      expect(find.byTooltip('删除会话'), findsWidgets);
      final button = find.byTooltip('删除会话').first;
      // AnimatedOpacity builds a FadeTransition, not an Opacity, so read the target value here.
      double fade() => tester
          .widget<AnimatedOpacity>(
            find
                .ancestor(of: button, matching: find.byType(AnimatedOpacity))
                .first,
          )
          .opacity;

      // Hidden, and a click aimed at where it sits must not delete anything: the slot is reserved
      // but inert, so a stray click falls through to the row instead of wiping a conversation.
      expect(fade(), 0);
      final titleBefore = tester.getRect(title);
      await tester.tapAt(tester.getCenter(button));
      await tester.pump();
      expect(harness.deleted, isEmpty);

      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: Offset.zero);
      addTearDown(mouse.removePointer);
      await mouse.moveTo(tester.getCenter(title));
      await tester.pump(const Duration(milliseconds: 200));

      expect(fade(), 1);
      // The UI contract forbids hover changing layout: revealing the icon must not shift the title.
      expect(tester.getRect(title), titleBefore);
      await tester.pumpWidget(const SizedBox());
    },
  );
}

class _HistoryHarness extends CompanionHarness {
  String active = 'two';
  String? lastSession;
  final sessions = <CompanionSession>[
    const CompanionSession(id: 'one', title: '旧会话'),
    const CompanionSession(id: 'two', title: '当前会话', isDefault: true),
    const CompanionSession(id: 'task', title: '任务记录样本', kind: 'task'),
  ];
  final messages = <String, List<CompanionMessage>>{
    'one': [
      const CompanionMessage('user', '第一段话题'),
      const CompanionMessage('assistant', '第一段回复'),
    ],
    'two': [
      ...List.generate(
        80,
        (index) => CompanionMessage('assistant', '较早消息 $index'),
      ),
      const CompanionMessage('user', '第二段话题'),
      const CompanionMessage('assistant', '第二段回复'),
    ],
    'task': [const CompanionMessage('assistant', '后台任务结果')],
  };
  @override
  Future<CompanionHistory> listSessions() async {
    // Tests can stall this list read to slip another refresh in.
    final held = gate;
    if (held != null) await held.future;
    return CompanionHistory(sessions, active);
  }

  /// Gate that stalls listSessions to reproduce full-load-not-landed, sidebar-refresh-slips-in.
  Completer<void>? gate;
  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async {
    openedSessions.add(id);
    if (activate) active = id;
    return [...messages[id]!];
  }

  /// Which sessions were read. Deleting a side session must not re-read the current
  /// one — that is the delete-seems-dead.
  final openedSessions = <String>[];

  @override
  List<String> get suggestions => const ['查看任务'];

  @override
  Future<CompanionTaskPage> listTasks({int offset = 0, int limit = 50}) async =>
      const CompanionTaskPage(
        tasks: [
          CompanionTask(
            id: 'task',
            title: '任务记录样本',
            status: 'completed',
            result: '后台任务结果',
          ),
        ],
        total: 1,
      );

  @override
  Future<CompanionSession?> newSession() async {
    const session = CompanionSession(id: 'new', title: '新对话');
    sessions.add(session);
    messages['new'] = [];
    active = 'new';
    return session;
  }

  final deleted = <CompanionSession>[];
  @override
  Future<CompanionHistory?> deleteSession(String id) async {
    final session = sessions.firstWhere((s) => s.id == id);
    if (session.isDefault) throw StateError('protected');
    deleted.add(session);
    sessions.remove(session);
    if (active == id) active = 'two';
    return CompanionHistory(sessions, active);
  }

  @override
  Future<void> restoreSession(String id) async {
    final session = deleted.firstWhere((s) => s.id == id);
    sessions.insert(0, session);
    deleted.remove(session);
  }

  @override
  Future<CompanionReply> respond(String message) async {
    lastSession = active;
    messages[active]!.addAll([
      CompanionMessage('user', message),
      const CompanionMessage('assistant', '新的回复'),
    ]);
    return const CompanionReply('新的回复', PupuMood.happy);
  }
}

class _StreamingHarness extends _HistoryHarness {
  final pending = Completer<CompanionReply>();
  @override
  Future<CompanionReply> respond(String message) => pending.future;
}

/// The delete control is revealed by hover and ignores clicks while hidden, so a test that wants
/// to use it has to move the mouse over the row first — the same thing a person does.
///
/// One mouse pointer has to serve the whole test: adding a second one while the first is still
/// attached trips the framework's mouse tracker.
Future<void> _hoverDelete(
  WidgetTester tester,
  TestGesture mouse,
  int index,
) async {
  await mouse.moveTo(tester.getCenter(find.byTooltip('删除会话').at(index)));
  await tester.pump(const Duration(milliseconds: 160));
}
