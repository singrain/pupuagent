import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/pi_harness.dart';

void main() {
  group('harnessEnvelope', () {
    test('参数里的 id 不会顶掉请求 id', () {
      // The models request carries its own id; it used to overwrite the envelope id,
      // so the reply landed on a number nobody waited for.
      final line = harnessEnvelope(7, 'model_profiles', 'zh', {
        'action': 'switch',
        'profileId': 'svc-1:deepseek',
      });
      expect(line['id'], 7);
      expect(line['method'], 'model_profiles');
      expect(line['locale'], 'zh');
      expect(line['profileId'], 'svc-1:deepseek');
    });

    test('参数叫 id 也一样顶不掉', () {
      expect(harnessEnvelope(3, 'anything', null, {'id': 'x'})['id'], 3);
      expect(
        harnessEnvelope(3, 'anything', null, {'method': 'x'})['method'],
        'anything',
      );
    });

    test('参数照常一并送出去', () {
      final line = harnessEnvelope(1, 'send', null, {'text': '你好', 'who': 2});
      expect(line['text'], '你好');
      expect(line['who'], 2);
      expect(line['id'], 1);
    });
  });

  test('模型列表请求用自己的字段名，不占用协议字段', () {
    // Only watch the arg name: to work it must coexist with the envelope id.
    final source = File('lib/agent/pi_harness.dart').readAsStringSync();
    expect(source.contains("'profileId': id"), isTrue);
    expect(source.contains("'action': action, 'id': id}"), isFalse);
  });

  group('harnessFailure', () {
    test('carries the code the backend sent', () {
      // Without this, "a turn is running" and "that key expired" arrive as the same exception.
      expect(harnessFailure('MODEL_BUSY').message, 'MODEL_BUSY');
    });

    test('trims and never leaves the message empty', () {
      expect(harnessFailure(' SESSION_NOT_FOUND ').message, 'SESSION_NOT_FOUND');
      expect(harnessFailure(null).message, 'harness request failed');
      expect(harnessFailure('   ').message, 'harness request failed');
      expect(harnessFailure(42).message, 'harness request failed');
    });
  });
}
