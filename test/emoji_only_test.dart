import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:pupu/agent/emoji_only.dart';

/// 贴表情那一轮，收尾事件里的 reply 就是那个表情。它已经挂在用户那条消息下了，
/// 再铺一条气泡就成了同一个回应出现两次（用户截图里就是这样）。
///
/// 这条判断要足够窄：只吞「整条回复就是一个表情」，不能顺手把短回复吞掉。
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

  // 光把函数写对不够——得确认它真的被用上了。这条读源码，因为那段收尾逻辑要求
  // 整个应用跑起来、还要吐一轮真实的流，代价太大；而漏掉的后果又正好是用户见到
  // 的那个现象（同一个表情出现两次）。
  test('收尾时确实拿它拦了一下', () {
    final source = File('lib/main.dart').readAsStringSync();
    expect(
      source.contains('isEmojiOnlyReply(reply)'),
      isTrue,
      reason: '收尾逻辑里没拦住纯表情回复，贴了表情又会多出一条气泡',
    );
  });
}
