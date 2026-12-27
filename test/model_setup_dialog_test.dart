import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/widgets/model_setup_dialog.dart';

class _Models extends CompanionHarness {
  final pending = <Completer<Map<String, dynamic>>>[];
  String? submitted;
  String? protocol;
  @override
  Future<CompanionReply> respond(String message) => throw UnimplementedError();

  @override
  Future<Map<String, dynamic>> discoverModels({
    required String provider,
    required String baseUrl,
    required String key,
    String? api,
  }) {
    final result = Completer<Map<String, dynamic>>();
    pending.add(result);
    return result.future;
  }

  @override
  Future<Map<String, dynamic>?> createModelProfile({
    required String provider,
    required String model,
    required String key,
    String? baseUrl,
    String? api,
  }) async {
    submitted = model;
    protocol = api;
    return {'switched': true};
  }
}

void main() {
  testWidgets(
    'discovery ignores stale replies, allows selection and manual fallback',
    (tester) async {
      final harness = _Models();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () => ModelSetupDialog.show(context, harness),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      final fields = find.byType(TextField);
      await tester.enterText(
        fields.first,
        'https://relay.example/v1/chat/completions',
      );
      await tester.enterText(fields.at(1), 'first');
      await tester.pump(const Duration(seconds: 1));
      expect(harness.pending.length, 1);
      await tester.enterText(fields.at(1), 'second');
      await tester.pump(const Duration(seconds: 1));
      harness.pending.last.complete({
        'models': ['m1'],
        'api': 'openai-completions',
      });
      harness.pending.first.complete({
        'models': ['stale'],
        'api': 'openai-responses',
      });
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byTooltip('选择模型'));
      await tester.tap(find.byTooltip('选择模型'));
      await tester.pumpAndSettle();
      expect(find.text('stale'), findsNothing);
      await tester.tap(find.text('m1'));
      await tester.pumpAndSettle();
      expect(tester.widget<TextField>(fields.last).controller!.text, 'm1');
      await tester.tap(find.byType(DropdownButton<String>).last);
      await tester.pumpAndSettle();
      await tester.tap(find.text('OpenAI Responses').last);
      await tester.pumpAndSettle();
      await tester.pump(const Duration(seconds: 1));
      harness.pending.last.complete({
        'models': [],
        'error': 'MODEL_LIST_UNAVAILABLE',
      });
      await tester.pumpAndSettle();
      expect(find.text('未获取到模型列表，可手动填写模型名。'), findsOneWidget);
      await tester.enterText(fields.last, 'manual');
      await tester.ensureVisible(find.text('测试并保存'));
      await tester.tap(find.text('测试并保存'));
      await tester.pumpAndSettle();
      expect(harness.submitted, 'manual');
      expect(harness.protocol, 'openai-responses');
    },
  );
}
