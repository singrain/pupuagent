import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/message_markdown.dart';
import 'package:pupu/agent/companion_harness.dart';

void main() {
  const desktop = MethodChannel('pupu/desktop');
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, null);
  });
  test(
    'preview remembers a name within this session and supports resting',
    () async {
      final harness = PreviewHarness();
      await harness.respond('叫我小明');
      expect((await harness.respond('我的名字')).text, contains('小明'));
      expect((await harness.respond('休息一下')).mood, PupuMood.sleep);
      expect(
        (await PreviewHarness().respond('我的名字')).text,
        contains('还没有接入大模型'),
      );
    },
  );

  testWidgets('pet opens input, sends preview response, and closes the card', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(PupuApp(harness: PreviewHarness()));
    expect(find.byType(TextField), findsNothing);
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 220));
    expect(find.text('本地互动预览'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '你好');
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    expect(find.text('工作中'), findsOneWidget);
    await tester.pump(const Duration(seconds: 1));
    expect(find.textContaining('很高兴待在你身边'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.tap(find.byTooltip('收起'));
    await tester.pump();
    expect(find.byType(TextField), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('waits for slide-out and ignores repeated opening taps', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final ready = Completer<void>();
    var preparations = 0;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'prepareChat') {
            preparations++;
            await ready.future;
          }
          return null;
        });
    await tester.pumpWidget(PupuApp(harness: PreviewHarness()));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.tapAt(const Offset(190, 464));
    await tester.pump(const Duration(milliseconds: 120));
    expect(preparations, 1);
    expect(find.byType(TextField), findsNothing);
    ready.complete();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 220));
    expect(find.byType(TextField), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('secret input stays hidden and streaming can be stopped', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final harness = _ControlledHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 220));
    expect(tester.widget<TextField>(find.byType(TextField)).obscureText, true);
    await tester.enterText(find.byType(TextField), 'test-secret-value');
    await tester.tap(find.byTooltip('发送'));
    await tester.pump();
    expect(find.text('你：test-secret-value'), findsNothing);
    expect(find.textContaining('密钥已安全提交'), findsOneWidget);
    harness.onPartial?.call('逐字到达的回复');
    await tester.pump();
    expect(find.text('逐字到达的回复'), findsOneWidget);
    await tester.tap(find.byTooltip('停止'));
    expect(harness.cancelled, true);
    harness.response.complete(const CompanionReply('已停止', PupuMood.idle));
    await tester.pump();
    expect(find.text('已停止'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'proactive reminder opens without stealing input and preserves chat',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final calls = <String>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, (call) async {
            calls.add(call.method);
            return null;
          });
      final harness = _NoticeHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      harness.onNotice?.call(
        const CompanionNotice(
          id: 'one',
          title: '喝水',
          text: '到时间啦：喝水',
          kind: 'reminder',
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.pump();
      expect(find.text('到时间啦：喝水'), findsOneWidget);
      expect(calls, contains('showNotice'));
      expect(calls, isNot(contains('focusChat')));
      expect(
        tester.widget<TextField>(find.byType(TextField)).focusNode!.hasFocus,
        false,
      );
      await tester.tap(find.text('知道了'));
      await tester.pump();
      expect(harness.acknowledged, ['one']);
      expect(find.textContaining('点点我'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('detail close restores chat; main close still collapses', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final harness = _DetailHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.enterText(find.byType(TextField), 'hello');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    expect(find.text('原来的聊天回复'), findsOneWidget);
    // The model entry in settings is now Connect a new model, same setup flow.
    for (final entry in ['查看记忆', '查看任务', '连接新模型']) {
      if (entry == '连接新模型') {
        await tester.tap(find.byTooltip('设置'));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 100));
        await tester.ensureVisible(find.text(entry));
      }
      await tester.ensureVisible(find.text(entry));
      await tester.tap(find.text(entry));
      await tester.pump();
      expect(find.byTooltip('返回聊天'), findsOneWidget);
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      if (entry == '连接新模型') {
        await tester.tap(find.byTooltip('返回聊天'));
        await tester.pump();
      }
      expect(find.byType(TextField), findsOneWidget);
      expect(find.text('原来的聊天回复'), findsOneWidget);
      expect(find.text('你：hello'), findsOneWidget);
    }
    // Memory and task pages are data views; only model setup leaves harness detail state.
    expect(harness.left, 1);
    await tester.tap(find.byTooltip('收起'));
    await tester.pump();
    expect(find.byType(TextField), findsNothing);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'a normal follow-up leaves an info page without restoring an old reply',
    (tester) async {
      final harness = _DetailHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.enterText(find.byType(TextField), 'hello');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      await tester.enterText(find.byType(TextField), '授权文件夹');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      expect(find.byTooltip('返回聊天'), findsOneWidget);
      await tester.enterText(find.byType(TextField), '继续聊');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      expect(find.byTooltip('返回聊天'), findsNothing);
      expect(find.text('你：继续聊'), findsOneWidget);
      await tester.tap(find.byTooltip('收起'));
      await tester.pump();
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      expect(find.text('你：继续聊'), findsOneWidget);
      expect(find.text('原来的聊天回复'), findsNothing);
      expect(harness.left, 1);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('Shift Enter inserts a newline at selection without sending', (
    tester,
  ) async {
    final harness = _ManyActionsHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    final field = find.byType(TextField);
    await tester.enterText(field, 'first second');
    final controller = tester.widget<TextField>(field).controller!;
    controller.selection = const TextSelection(baseOffset: 5, extentOffset: 6);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pump();
    expect(controller.text, 'first\nsecond');
    expect(controller.selection.baseOffset, 6);
    expect(harness.last, isNull);
    expect(tester.widget<TextField>(field).maxLines, 4);
    controller.value = const TextEditingValue(
      text: 'candidate',
      selection: TextSelection.collapsed(offset: 9),
      composing: TextRange(start: 0, end: 9),
    );
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    expect(controller.text, 'candidate');
    expect(harness.last, isNull);
    controller.value = const TextEditingValue(
      text: 'first\nsecond',
      selection: TextSelection.collapsed(offset: 12),
    );
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    expect(harness.last, 'first\nsecond');
    expect(controller.text, isEmpty);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('late detail response cannot overwrite restored chat', (
    tester,
  ) async {
    final harness = _DelayedDetailHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.enterText(find.byType(TextField), '授权文件夹');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.tap(find.byTooltip('返回聊天'));
    await tester.pump();
    expect(harness.cancelled, true);
    harness.pending.complete(const CompanionReply('过期的内页结果', PupuMood.idle));
    await tester.pump();
    expect(find.text('过期的内页结果'), findsNothing);
    expect(find.textContaining('点点我'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'markdown parses emphasis, code and links without loading images',
    (tester) async {
      final opened = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SizedBox(
              width: 300,
              child: MessageMarkdown(
                data: '# 标题\n\n**加粗** 和 `code`\n\n- 第一项\n- 第二项\n\n[来源](https://example.com/news)\n\n![图片说明](file:///private/secret.png)',
                onOpenLink: (url) async {
                  opened.add(url);
                },
              ),
            ),
          ),
        ),
      );
      expect(find.text('标题'), findsOneWidget);
      expect(find.textContaining('**加粗**'), findsNothing);
      expect(find.text('第一项'), findsOneWidget);
      expect(find.byType(Image), findsNothing);
      await tester.tap(find.text('来源'));
      await tester.pump();
      expect(opened, ['https://example.com/news']);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'quick actions scroll while configuration is available in settings',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final harness = _ManyActionsHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      expect(find.text('跳一下'), findsOneWidget);
      expect(find.text('查看记忆'), findsOneWidget);
      await tester.drag(
        find.byKey(const ValueKey('quick-actions')),
        const Offset(-700, 0),
        kind: PointerDeviceKind.mouse,
      );
      await tester.pump(const Duration(milliseconds: 500));
      await tester.tap(find.text('我的能力'));
      await tester.pump();
      expect(harness.last, isNull);
      expect(
        find.byKey(const ValueKey('ability-center-scroll')),
        findsOneWidget,
      );
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      await tester.tap(find.byTooltip('设置'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      // Only one model entry now: Connect a new model at the tail; the old settings
      // row was merged in.
      expect(find.text('设置模型'), findsNothing);
      await tester.ensureVisible(find.text('连接新模型'));
      await tester.tap(find.text('连接新模型'));
      await tester.pump();
      expect(harness.last, '设置模型');
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'a plan chip rides with the next message and comes off once it is sent',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final harness = _PlanHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      await tester.tap(find.text('计划'));
      await tester.pump();
      // A click only marks: nothing should be sent.
      expect(harness.last, isNull);
      expect(find.text('#计划'), findsOneWidget);
      // And it sits inside the composer before the cursor, not outside as a tag.
      final token = tester.getRect(find.text('#计划'));
      final field = tester.getRect(find.byType(TextField));
      expect(token.left, lessThan(field.left));
      expect((token.center.dy - field.center.dy).abs(), lessThan(8));

      // Click again removes; a second click re-attaches.
      await tester.tap(find.text('#计划'), warnIfMissed: false);
      await tester.pump();
      expect(find.text('#计划'), findsNothing);
      await tester.tap(find.text('计划'));
      await tester.pump();
      expect(find.text('#计划'), findsOneWidget);

      await tester.enterText(find.byType(TextField), '给图片压缩加个缓存');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      expect(harness.last, '给图片压缩加个缓存');
      expect(harness.planSeen, isTrue);
      expect(harness.thinkSeen, isFalse);
      // Plan belongs to that sentence: cleared on send.
      expect(find.text('#计划'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    '三思和计划只能挂一个，发出去时把轮数带上',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final harness = _PlanHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      await tester.tap(find.text('三思'));
      await tester.pump();
      expect(find.text('#三思'), findsOneWidget);

      // Plan is look-only, triple-think is think-thrice: one replaces the other.
      await tester.tap(find.text('计划'));
      await tester.pump();
      expect(find.text('#计划'), findsOneWidget);
      expect(find.text('#三思'), findsNothing);

      await tester.tap(find.text('三思'));
      await tester.pump();
      expect(find.text('#三思'), findsOneWidget);
      expect(find.text('#计划'), findsNothing);

      await tester.enterText(find.byType(TextField), '存储方案要不要换');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      expect(harness.last, '存储方案要不要换');
      expect(harness.thinkSeen, isTrue);
      expect(harness.planSeen, isFalse);
      // Belongs to that sentence only, cleared on send.
      expect(find.text('#三思'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    '忙碌时能挂三思，排队的这条轮到它时才真跑三轮',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final harness = _BusyQueueHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      await tester.tapAt(const Offset(190, 464));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));

      // First sentence running: the UI is busy.
      await tester.enterText(find.byType(TextField), '第一句');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();
      expect(harness.seen, ['第一句']);

      // Triple-think can attach while busy: it tags the next sentence, not the running turn.
      await tester.tap(find.text('三思'));
      await tester.pump();
      expect(find.text('#三思'), findsOneWidget);

      await tester.enterText(find.byType(TextField), '排队这句');
      await tester.testTextInput.receiveAction(TextInputAction.send);
      await tester.pump();

      // The mode rides the queued message; the chip leaves the composer.
      expect(harness.seen, ['第一句']);
      expect(find.text('#三思'), findsOneWidget);

      // When the first turn ends, the head sends itself — only then does triple-think run.
      harness.release();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 240));
      await tester.pump(const Duration(milliseconds: 240));
      expect(harness.seen, ['第一句', '排队这句']);
      expect(harness.thinkFlags, [false, true]);
      await tester.pumpWidget(const SizedBox());
    },
  );
}

class _PlanHarness extends PreviewHarness {
  String? last;
  bool? planSeen;
  bool? thinkSeen;
  @override
  List<String> get suggestions => ['计划', '三思', '休息一下', '查看记忆'];
  @override
  Future<CompanionReply> respond(String message) async {
    last = message;
    planSeen = planMode;
    thinkSeen = tripleThink;
    return const CompanionReply('好，我先出个方案。', PupuMood.think);
  }
}

class _BusyQueueHarness extends CompanionHarness {
  final _first = Completer<CompanionReply>();
  final seen = <String>[];
  final thinkFlags = <bool>[];

  @override
  List<String> get suggestions => ['计划', '三思', '休息一下', '查看记忆'];

  void release() => _first.complete(const CompanionReply('好', PupuMood.idle));

  @override
  Future<CompanionReply> respond(String message) {
    seen.add(message);
    thinkFlags.add(tripleThink);
    // Keep the first sentence running so the next queues.
    if (seen.length == 1) return _first.future;
    return Future.value(const CompanionReply('收到', PupuMood.idle));
  }
}

class _ManyActionsHarness extends PreviewHarness {
  String? last;
  @override
  List<String> get suggestions => [
    '跳一下',
    '休息一下',
    '查看记忆',
    '授权文件夹',
    '查看任务',
    '设置模型',
    '我的能力',
    '取消文件授权',
  ];
  @override
  Future<CompanionReply> respond(String message) async {
    last = message;
    return const CompanionReply('收到', PupuMood.idle);
  }
}

class _NoticeHarness extends PreviewHarness {
  final acknowledged = <String>[];
  @override
  Future<void> acknowledgeNotice(String id) async {
    acknowledged.add(id);
  }
}

class _ControlledHarness extends CompanionHarness {
  final response = Completer<CompanionReply>();
  bool cancelled = false;
  @override
  bool get sensitiveInput => true;
  @override
  Future<CompanionReply> respond(String message) => response.future;
  @override
  Future<void> cancel() async {
    cancelled = true;
  }
}

class _DetailHarness extends CompanionHarness {
  int left = 0;
  @override
  List<String> get suggestions => ['查看记忆', '我的能力', '查看任务', '设置模型'];
  @override
  Future<void> leaveDetail() async {
    left++;
  }

  @override
  Future<CompanionReply> respond(String message) async => CompanionReply(
    message == 'hello' ? '原来的聊天回复' : '# 内页\n\n**内容**',
    PupuMood.idle,
  );
}

class _DelayedDetailHarness extends _DetailHarness {
  final pending = Completer<CompanionReply>();
  bool cancelled = false;
  @override
  Future<CompanionReply> respond(String message) => pending.future;
  @override
  Future<void> cancel() async {
    cancelled = true;
  }
}
