import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/pi_harness.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  for (final origin in ['remoteTurn', 'collaboration']) {
    test(
      'real PiHarness forwards $origin lifecycle without a locally pending send',
      () async {
        final temp = await Directory.systemTemp.createTemp(
          'pupu-phone-transport-',
        );
        final script = File('${temp.path}/fixture.mjs');
        await script.writeAsString(
          r'''
import readline from 'node:readline';
const out = value => process.stdout.write(JSON.stringify(value)+'\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const r=JSON.parse(line);
 out({id:r.id,result:{text:'fixture',suggestions:[]}});
 if(r.method==='init') setTimeout(()=>{
  for(const phase of ['start','delta','message','done']) out({EVENT_ORIGIN:{id:'remote_fixture',sessionId:'fixture-session',phase,text:phase==='start'?'phone prompt':'phone reply',completed:phase==='done'}});
 },30);
});
'''
              .replaceAll('EVENT_ORIGIN', origin),
        );
        const data = MethodChannel('pupu/data');
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(data, (call) async {
              if (call.method == 'paths') {
                return {
                  'node': '${Directory.current.path}/.dev/node-runtime/node',
                  'harness': script.path,
                  'data': temp.path,
                  'roots': <String>[],
                };
              }
              return null;
            });
        final harness = PiHarness();
        final events = <CompanionCollaboration>[];
        final done = Completer<void>();
        harness.onCollaboration = (event) {
          events.add(event);
          if (event.phase == 'done') done.complete();
        };
        try {
          await harness.initialize();
          await done.future.timeout(const Duration(seconds: 5));
          expect(events.map((e) => e.phase), [
            'start',
            'delta',
            'message',
            'done',
          ]);
          expect(
            events.every(
              (e) =>
                  e.remoteUser == (origin == 'remoteTurn') &&
                  e.sessionId == 'fixture-session',
            ),
            true,
          );
          expect(events.first.text, 'phone prompt');
          expect(events.last.completed, true);
        } finally {
          harness.dispose();
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
              .setMockMethodCallHandler(data, null);
          await temp.delete(recursive: true);
        }
      },
    );
  }
}
