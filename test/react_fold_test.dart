import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/companion_harness.dart';
import 'package:pupu/agent/react_fold.dart';

/// 表情是「贴在你说的话下面」的回执。模型把表情也写成正文时，那一条气泡必须被收走，
/// 屏幕上只留一份；带字的回复不能被碰。
void main() {
  const react = CompanionReact(emoji: '👌');

  test('the emoji bubble right after the user message is dropped', () {
    final folded = foldReaction(const [
      CompanionMessage('user', 'ok'),
      CompanionMessage('assistant', '👌'),
    ], react);

    expect(folded.map((m) => m.text), ['ok']);
    expect(folded.single.react?.emoji, '👌');
  });

  test('a reply with words keeps its bubble', () {
    final folded = foldReaction(const [
      CompanionMessage('user', 'ok'),
      CompanionMessage('assistant', '好的 👌'),
    ], react);

    expect(folded.map((m) => m.text), ['ok', '好的 👌']);
    expect(folded.first.react?.emoji, '👌');
  });

  test('without a user message nothing is invented', () {
    final folded = foldReaction(const [
      CompanionMessage('assistant', '👌'),
    ], react);

    expect(folded.map((m) => m.text), ['👌']);
    expect(folded.single.react, isNull);
  });
}
