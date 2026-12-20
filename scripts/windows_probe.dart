// Alternate entry point for a disposable Windows CI user only. The normal
// desktop binary never runs the fixture or receives a test provider.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:pupu/agent/desktop_host.dart';
import 'package:pupu/agent/pi_harness.dart';
import 'package:pupu/l10n/pupu_localizations.dart';

void check(bool ok, String step) {
  if (!ok) throw StateError(step);
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (!Platform.isWindows || Platform.environment['GITHUB_ACTIONS'] != 'true') {
    exit(2);
  }
  await PupuL10n.initialize();
  try {
    await exerciseWindowsChat();
    exit(0);
  } catch (error) {
    if (error is StateError) debugPrint(error.message);
    exit(1);
  }
}

Future<void> exerciseWindowsChat() async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  server.listen((request) async {
    await request.drain<void>();
    final response = request.response;
    if (request.headers.value('authorization') != 'Bearer pupu-fixture-only') {
      response.statusCode = 401;
    } else {
      response.headers.contentType = ContentType(
        'text',
        'event-stream',
        charset: 'utf-8',
      );
      for (final finished in [false, true]) {
        final chunk = {
          'id': 'fixture',
          'object': 'chat.completion.chunk',
          'model': 'pupu-test',
          'created': 1,
          'choices': [
            {
              'index': 0,
              'delta': finished
                  ? {}
                  : {'role': 'assistant', 'content': 'Hello Pupu'},
              'finish_reason': finished ? 'stop' : null,
            },
          ],
        };
        response.write('data: ${jsonEncode(chunk)}\n\n');
      }
      response.write('data: [DONE]\n\n');
    }
    await response.close();
  });

  var client = PiHarness(host: DesktopHost.windows);
  try {
    await client.initialize();
    final initial = await client.listSessions();
    check(initial.sessions.isEmpty, 'expected an empty CI profile');
    for (final input in [
      '自定义服务',
      'http://127.0.0.1:${server.port}/v1',
      'OpenAI',
      'pupu-test',
    ]) {
      await client.respond(input);
    }
    check(client.sensitiveInput, 'expected a masked prompt');
    await client.respond('pupu-fixture-only');
    check((await client.respond('你好')).text == 'Hello Pupu', 'first reply');
    client.dispose();

    client = PiHarness(host: DesktopHost.windows);
    await client.initialize();
    check(!client.sensitiveInput, 'credential was not restored');
    final id = (await client.listSessions()).activeId;
    check(id != null, 'active conversation');
    final thread = await client.openSessionWindow(id!);
    check(thread.messages.any((m) => m.text == '你好'), 'UTF-8 history');
    check((await client.respond('继续')).text == 'Hello Pupu', 'second reply');
  } finally {
    client.dispose();
    await server.close(force: true);
  }
}
