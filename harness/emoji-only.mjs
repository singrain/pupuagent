/**
 * 一条消息是不是「只有一个表情」。
 *
 * 贴表情在历史里存成挂在用户消息上的 react 字段，不是一条消息。但模型有时会在同一轮里
 * 既调了 react、又把表情写成了正文——那样屏幕上一个表情会出现两次：一个挂在你说的话下面
 * （对的），另一个顶着「Pupu」又冒出来（多余的）。判断只看「整条内容除了空白和一个表情
 * 什么都不剩」，带字的回复（「好的 👍」）不算。
 */
export function isEmojiOnly(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return false;
  // 一个表情可能由多个 code point 组成（肤色、ZWJ 连字、变体选择符），
  // 数的是「几个可见字符」而不是「几个 code point」。
  let count = 0;
  let joiner = false;
  let lastWasRegional = false;
  for (const rune of trimmed) {
    const code = rune.codePointAt(0);
    // 变体选择符、零宽连接符、肤色修饰符跟着前一个字符走，不单独算。
    if (code === 0xfe0f || code === 0x200d || (code >= 0x1f3fb && code <= 0x1f3ff)) {
      // ZWJ 把后面那个新字符也并进来：👨‍💻 是一个人，不是两个。
      if (code === 0x200d) joiner = true;
      continue;
    }
    // 空白不该让「😄 」变成两个字符。
    if (code === 0x20 || code === 0x0a || code === 0x09) continue;
    if (joiner) {
      // 这个已经并在上一个表情里了。
      joiner = false;
      continue;
    }
    // 国旗是两个区域指示符拼出来的，第二个不单独算。
    if (code >= 0x1f1e6 && code <= 0x1f1ff && lastWasRegional) continue;
    lastWasRegional = code >= 0x1f1e6 && code <= 0x1f1ff;
    count += 1;
  }
  if (count !== 1) return false;
  for (const rune of trimmed) {
    if (isEmojiRune(rune.codePointAt(0))) return true;
  }
  return false;
}

const isEmojiRune = code =>
  (code >= 0x1f300 && code <= 0x1faff) ||
  (code >= 0x1f000 && code <= 0x1f2ff) ||
  (code >= 0x2600 && code <= 0x27bf) ||
  (code >= 0x2b00 && code <= 0x2bff) ||
  code === 0x2764 ||
  (code >= 0x1f1e6 && code <= 0x1f1ff);
