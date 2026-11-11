/// 一条回复是不是「只有一个表情」。
///
/// 贴表情这个动作在历史里存成挂在用户消息上的 react 字段，不是一条消息。但实时
/// 那一轮的收尾事件里，reply 就是那个表情本身——照原样推进消息流，屏幕上就会
/// 出现第二个表情：一个挂在你的消息下（对的），另一个顶着「Pupu」又出现一次
/// （多余的，看着像是同一个回应说了两遍）。
///
/// 所以收尾时先认一下：整条回复除了空白和一个表情符号之外什么都没有，就当它
/// 已经贴过、不再铺一条气泡。判断只在「没有任何文字」时成立——「好的 👍」这种
/// 带话的回复照常显示。
bool isEmojiOnlyReply(String text) {
  final trimmed = text.trim();
  if (trimmed.isEmpty) return false;

  // 一个表情可能由多个 code point 组成（肤色、ZWJ 连字、变体选择符），
  // 数的是「几个可见字符」而不是「几个 code point」。
  var count = 0;
  var joiner = false;
  var lastWasRegional = false;
  for (final rune in trimmed.runes) {
    // 变体选择符、零宽连接符、肤色修饰符跟着前一个字符走，不单独算。
    if (rune == 0xFE0F || rune == 0x200D || (rune >= 0x1F3FB && rune <= 0x1F3FF)) {
      // ZWJ 把后面那个新字符也并进来：👨‍💻 是一个人，不是两个。
      if (rune == 0x200D) joiner = true;
      continue;
    }
    // 空白不该让「😄 」变成两个字符。
    if (rune == 0x20 || rune == 0x0A || rune == 0x09) continue;
    if (joiner) {
      // 这个已经并在上一个表情里了。
      joiner = false;
      continue;
    }
    // 国旗是两个区域指示符拼出来的，第二个不单独算。
    if (rune >= 0x1F1E6 && rune <= 0x1F1FF && lastWasRegional) continue;
    lastWasRegional = rune >= 0x1F1E6 && rune <= 0x1F1FF;
    count += 1;
  }
  if (count != 1) return false;

  // 只认表情区段，避免把「好」「a」「1」这种单个字也当成表情吞掉。
  for (final rune in trimmed.runes) {
    if (_isEmoji(rune)) return true;
  }
  return false;
}

bool _isEmoji(int rune) =>
    (rune >= 0x1F300 && rune <= 0x1FAFF) ||
    (rune >= 0x1F000 && rune <= 0x1F2FF) ||
    (rune >= 0x2600 && rune <= 0x27BF) ||
    (rune >= 0x2B00 && rune <= 0x2BFF) ||
    rune == 0x2764 ||
    (rune >= 0x1F1E6 && rune <= 0x1F1FF);
