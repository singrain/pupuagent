import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/pi_harness.dart';

// Transport-loss behaviour for steering, run against the real PiHarness with a fake
// backend process. Offline: no model, no network, no product changes.
//
// The fake backend speaks the harness protocol and then exits, which is exactly the
// disconnect path under test.

/// Never depend on one machine's absolute paths: an explicit override first, then the
/// PATH, and only then the app's own runtime if it happens to be there.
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
  for (final candidate in [
    '${Directory.current.path}/.dev/node-runtime/node',
    '/usr/local/bin/node',
    '/opt/homebrew/bin/node',
  ]) {
    if (File(candidate).existsSync()) return candidate;
  }
  fail('no node runtime found: set PUPU_TEST_NODE to a node executable');
}

Future<Script> _fakeBackend(Directory folder, String afterSteer) async {
  final script = File('${folder.path}/fake.mjs');
  await script.writeAsString('const AFTER = "$afterSteer";\n' r'''
import readline from 'node:readline';
const out = x => process.stdout.write(JSON.stringify(x) + '\n');
let target;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line);
  if (r.method === 'send') {
    target = String(r.id);
    out({ run: { requestId: target, sessionId: 'live', epoch: 1, phase: 'start' } });
    return;
  }
  if (r.method === 'steer') {
    out({ id: r.id, result: { accepted: true } });
    out({ guidance: { phase: 'queued', guidanceId: r.guidanceId, text: r.text, sessionId: 'live', targetRunId: target } });
    if (AFTER === 'adopted') {
      out({ guidance: { phase: 'adopted', guidanceId: r.guidanceId, text: r.text, sessionId: 'live', targetRunId: target } });
    }
    if (AFTER === 'interrupted') {
      out({ guidance: { phase: 'interrupted', guidanceId: r.guidanceId, text: r.text, sessionId: 'live', targetRunId: target } });
    }
    setTimeout(() => process.exit(0), 60);
    return;
  }
  out({ id: r.id, result: { text: 'fixture', mood: 'idle' } });
});
''');
  return Script(script, afterSteer);
}

class Script {
  Script(this.file, this.afterSteer);
  final File file;
  final String afterSteer;
}

Future<_Fixture> _start(Directory folder, String afterSteer) async {
  final script = await _fakeBackend(folder, afterSteer);
  const data = MethodChannel('pupu/data');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(data, (call) async {
        if (call.method == 'paths') {
          return {
            'node': _resolveNode(),
            'harness': script.file.absolute.path,
            'data': folder.absolute.path,
            'roots': <String>[],
          };
        }
        return null;
      });
  final runs = <CompanionRun>[];
  final events = <CompanionGuidance>[];
  final started = Completer<CompanionRun>();
  final harness = PiHarness()
    ..onRun = (run) {
      runs.add(run);
      if (!started.isCompleted) started.complete(run);
    }
    ..onGuidance = events.add;
  addTearDown(() async {
    harness.dispose();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(data, null);
    await folder.delete(recursive: true);
  });
  return _Fixture(harness, runs, events, started);
}

class _Fixture {
  _Fixture(this.harness, this.runs, this.events, this.started);
  final PiHarness harness;
  final List<CompanionRun> runs;
  final List<CompanionGuidance> events;
  final Completer<CompanionRun> started;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('adopted guidance is never handed back when the transport dies', () async {
    final folder = await Directory('.dev/tmp').createTemp('pupu-steer-adopted-');
    final fixture = await _start(folder, 'adopted');
    final task = fixture.harness.respond('fixture only');
    final run = await fixture.started.future.timeout(const Duration(seconds: 5));
    final ack = await fixture.harness.steer(
      guidanceId: 'g-adopted',
      text: '采纳过的不该退回',
      sessionId: 'live',
      targetRunId: run.requestId,
      runEpoch: 1,
    );
    expect(ack.accepted, true);
    await task;
    await Future<void>.delayed(const Duration(milliseconds: 120));

    final phases = fixture.events.map((event) => event.phase).toList();
    expect(phases, contains('queued'));
    expect(phases, contains('adopted'));
    expect(
      fixture.events.where((event) => event.phase == 'interrupted'),
      isEmpty,
      reason: 'adoption removes the record, so nothing is returned twice',
    );
    expect(fixture.runs.last.phase, 'ended');
  });

  test('a disconnect that fires twice still returns the text exactly once', () async {
    final folder = await Directory('.dev/tmp').createTemp('pupu-steer-once-');
    final fixture = await _start(folder, 'queued');
    final task = fixture.harness.respond('fixture only');
    final run = await fixture.started.future.timeout(const Duration(seconds: 5));
    await fixture.harness.steer(
      guidanceId: 'g-once',
      text: '只归还一次',
      sessionId: 'live',
      targetRunId: run.requestId,
      runEpoch: 1,
    );
    await task;
    // Both the stream end and the exit callback fire; only one return may happen.
    await Future<void>.delayed(const Duration(milliseconds: 200));

    final returned = fixture.events
        .where((event) => event.phase == 'interrupted')
        .map((event) => event.text)
        .toList();
    expect(returned, ['只归还一次'], reason: 'idempotent: one return, not two');
    expect(fixture.runs.where((r) => r.phase == 'ended').length, 1,
        reason: 'the binding is released once');
  });

  test('an interrupted return happens once even if the transport then dies', () async {
    final folder = await Directory('.dev/tmp').createTemp('pupu-steer-interrupted-');
    final fixture = await _start(folder, 'interrupted');
    final task = fixture.harness.respond('fixture only');
    final run = await fixture.started.future.timeout(const Duration(seconds: 5));
    await fixture.harness.steer(
      guidanceId: 'g-interrupted',
      text: '中断过的不该退两次',
      sessionId: 'live',
      targetRunId: run.requestId,
      runEpoch: 1,
    );
    await task;
    await Future<void>.delayed(const Duration(milliseconds: 200));

    final returned = fixture.events
        .where((event) => event.phase == 'interrupted')
        .map((event) => event.text)
        .toList();
    expect(returned, ['中断过的不该退两次'],
        reason: 'interrupted is terminal: the later disconnect must not return it again');
  });
}
