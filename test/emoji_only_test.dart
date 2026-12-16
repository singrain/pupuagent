import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/emoji_only.dart';

/// In a react turn the reply is the emoji, already attached; another bubble shows it
/// twice (as in the user's screenshot).
///
/// The check must be narrow: only a reply that is exactly one emoji.
void main() {
  test('整条回复只有一个表情时判定为纯表情', () {
    for (final emoji in ['😄', '👌', '🙏', '🌙', '❤️', '👍🏻', '👨‍💻', '🇨🇳']) {
      expect(isEmojiOnlyReply(emoji), isTrue, reason: '「$emoji」应判为纯表情');
    }
  });

  test('前后带空白的单个表情也算', () {
    expect(isEmojiOnlyReply('  😄  '), isTrue);
    expect(isEmojiOnlyReply('😄\n'), isTrue);
  });

  test('带文字的回复不算，哪怕只有两个字', () {
    for (final text in ['好的', '好', '好 👍', '😄 收到', '嗯嗯', 'ok']) {
      expect(isEmojiOnlyReply(text), isFalse, reason: '「$text」不该被吞掉');
    }
  });

  test('两个表情不算——那是有意多说了一句，不该当作回应', () {
    expect(isEmojiOnlyReply('😄😄'), isFalse);
    expect(isEmojiOnlyReply('👌 🙏'), isFalse);
  });

  test('空字符串和纯空白不算', () {
    expect(isEmojiOnlyReply(''), isFalse);
    expect(isEmojiOnlyReply('   '), isFalse);
  });

  test('单个汉字或字母不能误判成表情', () {
    expect(isEmojiOnlyReply('一'), isFalse);
    expect(isEmojiOnlyReply('a'), isFalse);
    expect(isEmojiOnlyReply('1'), isFalse);
  });

  test('数字和符号不能误判成表情', () {
    expect(isEmojiOnlyReply('#'), isFalse);
    expect(isEmojiOnlyReply('+'), isFalse);
  });

  // Writing the function right isn't enough — confirm it's used: this reads source
  // since running that path needs the whole app; a miss is exactly what the user saw.
  test('收尾时确实拿它拦了一下', () {
    final source = File('lib/main.dart').readAsStringSync();
    expect(
      source.contains('isEmojiOnlyReply(reply)'),
      isTrue,
      reason: '收尾逻辑里没拦住纯表情回复，贴了表情又会多出一条气泡',
    );
  });
}
