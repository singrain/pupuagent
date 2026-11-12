import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/pi_harness.dart';

void main() {
  group('harnessEnvelope', () {
    test('参数里的 id 不会顶掉请求 id', () {
      // 模型列表这条请求自己带一个 id；以前它顺手把信封的 id 覆盖掉了，
      // 回应就落在一个没人等的号上，界面一直转圈到超时。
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
    // 只盯参数名：真要跑起来，它必须和信封的 id 共存。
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
