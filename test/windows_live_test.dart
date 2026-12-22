import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/windows_live.dart';

void main() {
  test(
    'Repeated previews stay local and stopping discards the last frame',
    () async {
      final live = await WindowsLive.start();
      final uri = Uri.parse(live.url);
      final client = HttpClient();
      addTearDown(() {
        client.close(force: true);
        live.close();
      });
      Future<int> send(String path, int value, {String? key}) async {
        final req = await client.postUrl(uri.resolve(path));
        req.headers.set('origin', uri.origin);
        req.headers.set('x-pupu', key ?? uri.fragment);
        req.headers.contentType = ContentType('image', 'jpeg');
        req.contentLength = 5;
        req.add([255, 216, value, 255, 217]);
        final response = await req.close();
        await response.drain<void>();
        return response.statusCode;
      }

      expect(await send('/preview', 1, key: 'bad'), 403);
      expect(live.preview.value, isNull);
      // Send the next preview as soon as the previous one is acknowledged.
      for (var n = 1; n <= 32; n++) {
        expect(await send('/preview', n), 204);
        expect(live.preview.value, [255, 216, n, 255, 217]);
      }
      expect(await send('/stop', 0, key: 'bad'), 403);
      expect(live.preview.value, isNotNull);
      expect(await send('/stop', 0), 204);
      expect(await live.frame, isNull);
      expect(live.preview.value, isNull);
    },
  );

  test('Live accepts a reviewed JPEG only from the launching page', () async {
    final live = await WindowsLive.start();
    final uri = Uri.parse(live.url);
    final client = HttpClient();
    addTearDown(() {
      client.close(force: true);
      live.close();
    });
    final page = await (await client.getUrl(Uri.parse(uri.origin))).close();
    final html = await utf8.decodeStream(page);
    expect(html, contains('getDisplayMedia'));
    expect(html, isNot(contains(uri.fragment)));
    final bytes = [255, 216, 1, 2, 255, 217];
    Future<int> post(String origin, String key) async {
      final req = await client.postUrl(uri.resolve('/frame'));
      req.headers.set('origin', origin);
      req.headers.set('x-pupu', key);
      req.headers.contentType = ContentType('image', 'jpeg');
      req.contentLength = bytes.length;
      req.add(bytes);
      final response = await req.close();
      await response.drain<void>();
      return response.statusCode;
    }

    expect(await post('https://example.invalid', uri.fragment), 403);
    expect(await post(uri.origin, 'invalid'), 403);
    expect(await post(uri.origin, uri.fragment), 204);
    expect(await live.frame, bytes);
  });
  test('Closing Live discards a pending frame', () async {
    final live = await WindowsLive.start();
    live.close();
    expect(await live.frame, isNull);
  });
}
