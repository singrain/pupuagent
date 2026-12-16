import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/main.dart';
import 'package:pupu/widgets/companion_image.dart';

/// Steering is a user turn like any other, so a picture staged next to the words has to
/// make the same trip. The backend is stubbed: what matters here is what leaves the
/// composer and whether it comes back when the delivery never landed.
class _SteerImageHarness extends CompanionHarness {
  CompanionSteerResult steerResult = const CompanionSteerResult(
    accepted: true,
    reason: null,
    duplicate: false,
  );
  String? lastGuidanceId;
  List<CompanionAttachmentDraft> steeredAttachments = const [];
  CompanionAttachmentDraft? nextPick;

  @override
  Future<CompanionReply> respond(String message) async =>
      const CompanionReply('好呀', PupuMood.idle);

  @override
  bool get imageInputSupported => true;

  @override
  Future<CompanionHistory> listSessions() async => CompanionHistory(const [
    CompanionSession(id: 'live', title: '当前会话', isDefault: true),
  ], 'live');

  @override
  Future<List<CompanionMessage>> openSession(
    String id, {
    bool activate = false,
  }) async => const [];

  @override
  Future<List<CompanionAttachmentDraft>> chooseAttachments() async {
    final draft = nextPick;
    nextPick = null;
    return draft == null ? const [] : [draft];
  }

  @override
  Future<CompanionSteerResult> steer({
    required String guidanceId,
    required String text,
    required String sessionId,
    required String targetRunId,
    required int runEpoch,
    List<CompanionAttachmentDraft> attachments = const [],
  }) async {
    lastGuidanceId = guidanceId;
    steeredAttachments = [...attachments];
    return steerResult;
  }
}

void main() {
  const desktop = MethodChannel('pupu/desktop');

  Future<_SteerImageHarness> pumpChat(WidgetTester tester) async {
    tester.view.physicalSize = const Size(380, 524);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (_) async => null);
    addTearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(desktop, null);
    });
    final harness = _SteerImageHarness();
    await tester.pumpWidget(PupuApp(harness: harness));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    harness.onRun!(
      const CompanionRun(requestId: 'r1', sessionId: 'live', epoch: 1),
    );
    await tester.pump();
    return harness;
  }

  Future<void> attach(
    WidgetTester tester,
    _SteerImageHarness harness,
  ) async {
    harness.nextPick = CompanionAttachmentDraft(
      id: 'att-steer',
      name: 'att-steer.png',
      mime: 'image/png',
      bytesBase64: 'AAAA',
    );
    await tester.tap(find.byTooltip('添加图片或文件'));
    await tester.pump();
    await tester.pump();
  }

  Future<void> steer(WidgetTester tester, String text) async {
    await tester.enterText(find.byType(TextField), text);
    await tester.pump();
    await tester.sendKeyDownEvent(LogicalKeyboardKey.meta);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.meta);
    await tester.pump();
    await tester.pump();
  }

  testWidgets('a picture staged beside ⌘+Enter goes out with the guidance', (
    tester,
  ) async {
    final harness = await pumpChat(tester);
    await attach(tester, harness);
    expect(find.text('att-steer.png'), findsOneWidget);

    await steer(tester, '这一步改成按天统计');

    expect(harness.lastGuidanceId, isNotNull, reason: '⌘+Enter steers');
    expect(
      harness.steeredAttachments.map((draft) => draft.id),
      ['att-steer'],
      reason: 'the image must ride the guidance request, not stay in the box',
    );
    expect(
      find.text('att-steer.png'),
      findsNothing,
      reason: 'delivered pictures leave the composer',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a refused guidance keeps the picture where it was', (
    tester,
  ) async {
    final harness = await pumpChat(tester);
    harness.steerResult = const CompanionSteerResult(
      accepted: false,
      reason: 'QUEUE_FULL',
      duplicate: false,
    );
    await attach(tester, harness);

    await steer(tester, '插一句');

    expect(
      find.text('att-steer.png'),
      findsOneWidget,
      reason: 'a refusal must not consume the picture',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an interrupted guidance brings its picture back', (tester) async {
    final harness = await pumpChat(tester);
    await attach(tester, harness);
    await steer(tester, '插一句');
    expect(find.text('att-steer.png'), findsNothing);

    harness.onGuidance!(
      CompanionGuidance(
        phase: 'interrupted',
        guidanceId: harness.lastGuidanceId!,
        text: '插一句',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();

    expect(
      find.text('att-steer.png'),
      findsOneWidget,
      reason: 'a picture that never landed belongs back in the composer',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('an adopted guidance keeps its picture on the user line', (
    tester,
  ) async {
    final harness = await pumpChat(tester);
    // The message body needs the big window: expand first.
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(desktop, (call) async {
          if (call.method == 'setMode' || call.method == 'setRegions') {
            tester.view.physicalSize = const Size(1280, 900);
          }
          return null;
        });
    await tester.tap(find.byTooltip('展开窗口'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    await attach(tester, harness);
    await steer(tester, '插一句');
    expect(find.byType(CompanionImage), findsNothing);

    harness.onGuidance!(
      CompanionGuidance(
        phase: 'adopted',
        guidanceId: harness.lastGuidanceId!,
        text: '插一句',
        sessionId: 'live',
        targetRunId: 'r1',
      ),
    );
    await tester.pump();
    await tester.pump();

    // The image left the composer, so it must reach the message — or it looks lost.
    expect(find.text('插一句'), findsOneWidget);
    expect(
      find.byType(CompanionImage),
      findsOneWidget,
      reason: 'the adopted guidance must carry the picture it was sent with',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  });
}
