import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';

/// Reasoning and the answer are separate things.
///
/// Guards pollution: spliced into text, copy, search and future context would
/// treat reasoning as the reply.
void main() {
  test('思考内容不混进正文', () {
    const message = CompanionMessage(
      'assistant',
      '答案是 42',
      reasoning: '先算 6 乘 7',
    );

    expect(message.text, '答案是 42');
    expect(message.text.contains('先算'), isFalse);
    expect(message.reasoning, '先算 6 乘 7');
  });

  test('没有思考的回复，reasoning 是 null 而不是空串', () {
    const message = CompanionMessage('assistant', '嗯');
    expect(message.reasoning, isNull);
  });

  test('用户的消息不会带思考内容', () {
    const message = CompanionMessage('user', '这个问题怎么解');
    expect(message.reasoning, isNull);
    expect(message.text, '这个问题怎么解');
  });
}
