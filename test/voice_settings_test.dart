import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/main.dart';
import 'package:pupu/agent/companion_harness.dart';

void main() {
  testWidgets(
    'long press opens focused input, release ends native dictation and does not send',
    (tester) async {
      tester.view.physicalSize = const Size(380, 524);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final calls = <String>[];
      int? voiceID;
      const channel = MethodChannel('pupu/desktop');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            calls.add(call.method);
            if (call.method == 'getVoiceSettings') {
              return {'shortcut': 'control', 'longPress': true};
            }
            if (call.method == 'startSpeechInput') {
              voiceID = call.arguments as int;
              return true;
            }
            return null;
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, null),
      );
      final harness = _VoiceHarness();
      await tester.pumpWidget(PupuApp(harness: harness));
      final hold = await tester.startGesture(const Offset(190, 464));
      await tester.pump(const Duration(milliseconds: 150));
      // Desktop holds are detected by the native mouse monitor, including
      // the first click on an inactive borderless window.
      Future<void> nativeEvent(String method, [Object? args]) async {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .handlePlatformMessage(
              channel.name,
              const StandardMethodCodec().encodeMethodCall(
                MethodCall(method, args),
              ),
              (_) {},
            );
        await tester.pump();
      }

      await nativeEvent('beginPetVoice');
      for (var i = 0; i < 4; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(calls.where((c) => c == 'startSpeechInput').length, 1);
      expect(find.byType(TextField), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).focusNode!.hasFocus,
        true,
      );
      await nativeEvent('speechEvent', {'id': voiceID, 'text': '你好噗噗'});
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '你好噗噗',
      );
      await nativeEvent('endPetVoice');
      // Final recognition results can arrive after capture has stopped.
      await nativeEvent('speechEvent', {'id': voiceID, 'text': '你好噗噗。'});
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '你好噗噗。',
      );
      await hold.up();
      await tester.pump();
      expect(calls, contains('stopSpeechInput'));
      expect(harness.sent, 0);
      expect(find.byType(TextField), findsOneWidget);
      calls.clear();
      final drag = await tester.startGesture(const Offset(190, 464));
      await drag.moveBy(const Offset(40, 0));
      await tester.pump(const Duration(milliseconds: 700));
      await drag.up();
      await tester.pump();
      expect(calls, isNot(contains('startSpeechInput')));
      await tester.tap(find.byTooltip('设置'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('长按快捷键'), findsOneWidget);
      await nativeEvent('speechEvent', {'id': voiceID, 'text': '迟到的内容'});
      // Leaving chat invalidates late callbacks; they cannot overwrite the draft.
      expect(find.byType(TextField), findsNothing);
      // Settings now has several dropdowns (close button, long-press shortcut); take the last for voice.
      await tester.ensureVisible(find.byType(DropdownButton<String>).last);
      await tester.tap(find.byType(DropdownButton<String>).last);
      await tester.pump(const Duration(milliseconds: 300));
      await tester.tap(find.text('Option').last);
      await tester.pump(const Duration(milliseconds: 300));
      expect(calls, contains('setVoiceSettings'));
      expect(
        tester
            .widget<DropdownButton<String>>(
              find.byType(DropdownButton<String>).last,
            )
            .value,
        'option',
      );
      await tester.tap(find.byTooltip('返回聊天'));
      await tester.pump();
      expect(find.byType(TextField), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        '你好噗噗。',
      );
      expect(harness.sent, 0);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('voice cannot put spoken text into a secret input', (
    tester,
  ) async {
    const channel = MethodChannel('pupu/desktop');
    var starts = 0;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, (call) async {
          if (call.method == 'startSpeechInput') starts++;
          return null;
        });
    addTearDown(
      () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null),
    );
    await tester.pumpWidget(PupuApp(harness: _VoiceHarness(secret: true)));
    await tester.tapAt(const Offset(190, 464));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 240));
    await tester.tap(find.byTooltip('语音输入'));
    await tester.pump();
    expect(starts, 0);
    expect(find.text('请先回到普通聊天再使用语音。'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}

class _VoiceHarness extends CompanionHarness {
  _VoiceHarness({this.secret = false});
  final bool secret;
  int sent = 0;
  @override
  bool get sensitiveInput => secret;
  @override
  Future<CompanionReply> respond(String message) async {
    sent++;
    return const CompanionReply('reply', PupuMood.idle);
  }
}
