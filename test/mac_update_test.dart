import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/mac_update.dart';

void main() {
  test('only the main bundle executable determines the install target', () {
    expect(
      macBundlePath('/Applications/Pupu.app/Contents/MacOS/pupu'),
      '/Applications/Pupu.app',
    );
    expect(macBundlePath('/usr/local/bin/pupu'), isNull);
    expect(
      macBundlePath('/Applications/Pupu.app/Contents/MacOS/helper'),
      isNull,
    );
    expect(macBundlePath('Pupu.app/Contents/MacOS/pupu'), isNull);
  });

  for (final ready in [false, true]) {
    test('staged Mac update, child readiness = $ready', () async {
      final root = await Directory.systemTemp.createTemp('pupu swap ');
      addTearDown(() => root.delete(recursive: true));
      final app = await Directory('${root.path}/Pupu.app').create();
      final work = await root.createTemp('update ');
      await File('${app.path}/old').writeAsString('previous installation');
      final bin = await Directory('${work.path}/next.app/Contents/MacOS')
          .create(recursive: true);
      final child = File('${bin.path}/pupu');
      await child.writeAsString(
        ready
            ? '#!/bin/sh\necho "PUPU_READY:\$\$"\nsleep 1\n'
            : '#!/bin/sh\nexit 1\n',
      );
      await Process.run('/bin/chmod', ['+x', child.path]);
      // Never launch the real desktop app in a test.
      final script = swapMacUpdate.replaceAll('/usr/bin/open "\$app"', 'true');
      final result = await Process.run('/bin/sh', [
        '-c',
        script,
        'swap',
        work.path,
        app.path,
        '99999999',
      ]);
      expect(result.exitCode == 0, ready, reason: result.stderr.toString());
      expect(await File('${app.path}/old').exists(), !ready);
      expect(await File('${app.path}/Contents/MacOS/pupu').exists(), ready);
    }, skip: !Platform.isMacOS);
  }
}
