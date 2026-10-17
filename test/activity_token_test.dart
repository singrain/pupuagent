import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/pi_harness.dart';

// The App Nap suppressor must be tied to the real task lifecycle: held while the backend
// reports work and released when the process goes away. Offline: a fake backend process
// plus a recording pupu/data channel, no model, no network, no product changes.

/// Never depend on one machine's absolute paths: an explicit override first, then PATH.
String _resolveNode() {
  final override = Platform.environment['PUPU_TEST_NODE'];
  if (override != null && File(override).existsSync()) return override;
  try {
    final which = Process.runSync('which', ['node']);
    final found = (which.stdout as String).trim();
    if (which.exitCode == 0 && found.isNotEmpty && File(found).existsSync()) return found;
  } catch (_) {
    /* fall through */
  }
  for (final candidate in const [
    '/usr/local/bin/node',
    '/opt/homebrew/bin/node',
  ]) {
    if (File(candidate).existsSync()) return candidate;
  }
  fail('no node runtime found: set PUPU_TEST_NODE to a node executable');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('the task lifecycle holds and releases the App Nap suppressor', () async {
    final folder = await Directory('.dev/tmp').createTemp('pupu-activity-');
    final script = File('${folder.path}/fake.mjs');
    await script.writeAsString(r'''
import readline from 'node:readline';
const out = x => process.stdout.write(JSON.stringify(x) + '\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line);
  if (r.method === 'ping') { out({ heartbeat: true }); return; }
  out({ id: r.id, result: { text: 'fixture', mood: 'idle' } });
  // Real work starts, then the process goes away: both transitions must reach the host.
  out({ activity: true });
  setTimeout(() => process.exit(0), 80);
});
''');
    const data = MethodChannel('pupu/data');
    final calls = <Map<String, Object?>>[];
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
          if (call.method == 'runActivity') {
            calls.add(Map<String, Object?>.from(call.arguments as Map));
            return 1;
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
    await harness.respond('fixture only');
    await Future<void>.delayed(const Duration(milliseconds: 300));

    final held = calls.where((c) => c['active'] == true).toList();
    final released = calls.where((c) => c['active'] == false).toList();
    expect(held, isNotEmpty, reason: 'real work must hold the suppressor');
    // One id per process instance, so a replaced backend cannot release the new one's
    // activity by accident.
    expect(held.every((c) => '${c['id']}'.startsWith('backend-')), isTrue,
        reason: 'the id is scoped to a process instance');
    expect(released, isNotEmpty,
        reason: 'the suppressor must be released when the process goes away');
    expect(released.first['id'], held.last['id'],
        reason: 'the release must use the id the process acquired');
  });
}
