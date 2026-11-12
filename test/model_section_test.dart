import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/ui/pupu_ui.dart';
import 'package:pupu/widgets/model_section.dart';

/// A backend that remembers what it was asked, so the test can tell "the row was tapped" from
/// "the row was drawn" — the two look identical on screen.
class _ModelHarness extends CompanionHarness {
  _ModelHarness({this.keys = const {}, this.reject = false, this.busy = false});
  final Map<String, String> keys;
  final bool reject;
  final bool busy;
  final switched = <String>[];
  final asked = <String>[];

  @override
  Future<CompanionReply> respond(String message) async =>
      CompanionReply('ok', PupuMood.idle);

  @override
  Future<Map<String, dynamic>> modelProfiles({
    String action = 'list',
    String? id,
  }) async => {
    'current': 'a',
    'profiles': [
      {'id': 'a', 'model': 'deepseek-flash', 'provider': 'deepseek', 'account': 'svc-a', 'current': true},
      {'id': 'b', 'model': 'deepseek-v4.1-flash', 'provider': 'pupu-custom', 'baseUrl': 'https://opencode.ai/zen/go/v1', 'account': 'svc-b', 'current': false},
    ],
  };

  @override
  Future<String?> keyFor(String account) async {
    asked.add(account);
    return keys[account];
  }

  @override
  Future<Map<String, dynamic>?> switchModel(String id, String key) async {
    if (busy) throw StateError('MODEL_BUSY');
    if (reject) throw Exception('PROBE_FAILED');
    switched.add('$id:$key');
    return {'switched': true};
  }
}

Widget _host(Widget child) => MaterialApp(
  theme: PupuTheme.light(),
  home: Scaffold(body: SingleChildScrollView(child: child)),
);

void main() {
  testWidgets('lists every remembered setup and marks the one in use', (tester) async {
    await tester.pumpWidget(_host(ModelSection(harness: _ModelHarness())));
    await tester.pumpAndSettle();
    expect(find.text('deepseek-flash'), findsOneWidget);
    expect(find.text('deepseek-v4.1-flash'), findsOneWidget);
    // The service, not the model name twice: two setups on one host have to be tellable apart.
    expect(find.text('opencode.ai'), findsOneWidget);
    expect(find.text('使用中'), findsOneWidget);
  });

  testWidgets('tapping another setup reads its key and asks for a switch', (tester) async {
    final harness = _ModelHarness(keys: {'svc-b': 'sk-b'});
    await tester.pumpWidget(_host(ModelSection(harness: harness)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('deepseek-v4.1-flash'));
    await tester.pumpAndSettle();
    expect(harness.asked, ['svc-b']);
    expect(harness.switched, ['b:sk-b']);
  });

  testWidgets('tapping the setup already in use does nothing', (tester) async {
    final harness = _ModelHarness(keys: {'svc-a': 'sk-a'});
    await tester.pumpWidget(_host(ModelSection(harness: harness)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('deepseek-flash'));
    await tester.pumpAndSettle();
    expect(harness.asked, isEmpty);
    expect(harness.switched, isEmpty);
  });

  testWidgets('a setup whose key is gone says so instead of trying', (tester) async {
    final harness = _ModelHarness(keys: {});
    await tester.pumpWidget(_host(ModelSection(harness: harness)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('deepseek-v4.1-flash'));
    await tester.pumpAndSettle();
    expect(harness.switched, isEmpty);
    expect(find.textContaining('没有可用的密钥'), findsOneWidget);
  });

  testWidgets('a rejected key is reported and does not claim success', (tester) async {
    final harness = _ModelHarness(keys: {'svc-b': 'sk-dead'}, reject: true);
    await tester.pumpWidget(_host(ModelSection(harness: harness)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('deepseek-v4.1-flash'));
    await tester.pumpAndSettle();
    expect(find.textContaining('没能连上服务'), findsOneWidget);
    // Still showing the old setup as current: nothing was switched.
    expect(find.text('使用中'), findsOneWidget);
  });

  testWidgets('a switch refused because Pupu is working says so, not "expired key"', (
    tester,
  ) async {
    final harness = _ModelHarness(keys: {'svc-b': 'sk-live'}, busy: true);
    await tester.pumpWidget(_host(ModelSection(harness: harness)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('deepseek-v4.1-flash'));
    await tester.pumpAndSettle();
    // The two failures have the same shape on the wire; only the code tells them apart, so
    // telling the user their key expired when it has not is the thing this guards.
    expect(find.textContaining('正在做任务'), findsOneWidget);
    expect(find.textContaining('没能连上服务'), findsNothing);
    expect(harness.switched, isEmpty);
  });

  testWidgets('an empty history invites a first setup rather than showing nothing', (tester) async {
    final harness = _EmptyHarness();
    await tester.pumpWidget(_host(ModelSection(harness: harness)));
    await tester.pumpAndSettle();
    expect(find.textContaining('还没有设置过模型'), findsOneWidget);
  });
}

class _EmptyHarness extends CompanionHarness {
  @override
  Future<CompanionReply> respond(String message) async =>
      CompanionReply('ok', PupuMood.idle);

  @override
  Future<Map<String, dynamic>> modelProfiles({
    String action = 'list',
    String? id,
  }) async => {'current': null, 'profiles': <dynamic>[]};
}
