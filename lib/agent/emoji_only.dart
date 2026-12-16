/// Whether a reply is just one emoji.
///
/// React is stored as a react field on the user message, not a message; but a live
/// reply is the emoji itself and would show twice. So if the reply is blank plus one
/// emoji, treat it as already reacted. Only when there is no text — "ok 👍" still shows.
///
bool isEmojiOnlyReply(String text) {
  final trimmed = text.trim();
  if (trimmed.isEmpty) return false;

  // An emoji may be several code points (skin tone, ZWJ, variation selectors):
  // count visible characters.
  var count = 0;
  var joiner = false;
  var lastWasRegional = false;
  for (final rune in trimmed.runes) {
    // Variation selectors, ZWJ and skin modifiers attach to the previous char.
    if (rune == 0xFE0F || rune == 0x200D || (rune >= 0x1F3FB && rune <= 0x1F3FF)) {
      // ZWJ joins the next char too: 👨‍💻 is one.
      if (rune == 0x200D) joiner = true;
      continue;
    }
    // Whitespace must not make 😄 two characters.
    if (rune == 0x20 || rune == 0x0A || rune == 0x09) continue;
    if (joiner) {
      // Already joined into the previous one.
      joiner = false;
      continue;
    }
    // Flags are two regional indicators; the second does not count.
    if (rune >= 0x1F1E6 && rune <= 0x1F1FF && lastWasRegional) continue;
    lastWasRegional = rune >= 0x1F1E6 && rune <= 0x1F1FF;
    count += 1;
  }
  if (count != 1) return false;

  // Emoji ranges only, so "ok", "a", "1" are not swallowed as emoji.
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
