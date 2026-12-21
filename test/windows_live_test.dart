import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/windows_live.dart';

void main() {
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
