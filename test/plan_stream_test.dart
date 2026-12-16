import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/pi_harness.dart';

// Plans must arrive live: every backend plan change is an event; previously it
// waited for turn end. Offline test: fake backend + recording callbacks.

String _resolveNode() {
  final override = Platform.environment['PUPU_TEST_NODE'];
  if (override != null && File(override).existsSync()) return override;
  try {
    final which = Process.runSync('which', ['node']);
    final found = (which.stdout as String).trim();
    if (which.exitCode == 0 && found.isNotEmpty && File(found).existsSync()) {
      return found;
    }
  } catch (_) {
    /* fall through */
  }
  for (final candidate in const ['/usr/local/bin/node', '/opt/homebrew/bin/node']) {
    if (File(candidate).existsSync()) return candidate;
  }
  fail('no node runtime found: set PUPU_TEST_NODE to a node executable');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('后端每报一次清单，界面就收到一次', () async {
    final folder = await Directory('.dev/tmp').createTemp('pupu-plan-');
    final script = File('${folder.path}/fake.mjs');
    await script.writeAsString(r'''
import readline from 'node:readline';
const out = x => process.stdout.write(JSON.stringify(x) + '\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line);
  if (r.method === 'ping') { out({ heartbeat: true }); return; }
  out({ id: r.id, result: { text: 'fixture', mood: 'idle' } });
  // Two plan updates simulating step-by-step progress.
  out({ id: r.id, plan: { items: [
    { step: '读代码', status: 'in_progress' },
    { step: '改代码', status: 'pending' },
  ] } });
  setTimeout(() => {
    out({ id: r.id, plan: { items: [
      { step: '读代码', status: 'completed' },
      { step: '改代码', status: 'in_progress' },
    ] } });
  }, 60);
});
''');
    final data = MethodChannel('pupu/data');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(data, (call) async {
          if (call.method == 'paths') {
            return {
              'node': _resolveNode(),
              'harness': script.absolute.path,
              'data': folder.absolute.path,
              'roots': <String>[],
            };
          }
          return null;
        });
    addTearDown(() async {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(data, null);
      await folder.delete(recursive: true);
    });

    final harness = PiHarness();
    addTearDown(harness.dispose);
    final seen = <CompanionPlan>[];
    harness.onPlan = seen.add;

    await harness.respond('fixture only');
    await Future<void>.delayed(const Duration(milliseconds: 400));

    expect(seen.length, greaterThanOrEqualTo(2), reason: '两次更新都要送到，不能攒到最后');
    expect(seen.first.steps.length, 2);
    expect(seen.first.steps.first.running, isTrue, reason: '第一条应该在跑');
    expect(seen.last.steps.first.done, isTrue, reason: '后一次应该已经勾上了第一条');
    expect(seen.last.steps.last.running, isTrue);
  });
}
