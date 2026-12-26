import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../scripts/windows_probe.dart' show exerciseWindowsChat;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'Windows desktop bridge uses only the matching service credential',
    () async {
      final data = await Directory.systemTemp.createTemp('pupu bridge ');
      final keys = <String, String>{};
      final node = await Process.run('node', ['-p', 'process.execPath']);
      expect(node.exitCode, 0);
      const channel = MethodChannel('pupu/data');
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(channel, (call) async {
        switch (call.method) {
          case 'paths':
            return {
              'data': data.path,
              'node': (node.stdout as String).trim(),
              'harness': File('harness/server.mjs').absolute.path,
              'roots': <String>[],
            };
          case 'getKey':
            return keys[(call.arguments as Map)['account'] as String];
          case 'saveKey':
            keys[(call.arguments as Map)['account'] as String] =
                (call.arguments as Map)['key'] as String;
            return null;
          default:
            throw MissingPluginException();
        }
      });
      addTearDown(() async {
        messenger.setMockMethodCallHandler(channel, null);
        // Windows keeps the child's working directory locked briefly after the
        // harness is killed; retry instead of failing the test on that timing.
        for (var attempt = 0; attempt < 50; attempt++) {
          if (!await data.exists()) return;
          try {
            await data.delete(recursive: true);
            return;
          } on FileSystemException {
            if (attempt == 49) rethrow;
            await Future<void>.delayed(const Duration(milliseconds: 100));
          }
        }
      });
      await exerciseWindowsChat();
      expect(keys.keys.single, matches(RegExp(r'^svc-[a-f0-9]{24}$')));
    },
    timeout: const Timeout(Duration(seconds: 60)),
  );
}
