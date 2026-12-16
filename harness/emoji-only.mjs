/**
 * Whether a message is just one emoji.
 *
 * React is stored as a react field on the user message, not a message; but the model
 * sometimes calls react and writes the emoji into the reply — it would appear twice.
 * Blank plus one emoji only; replies with text (ok 👍) do not count.
 */
export function isEmojiOnly(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return false;
  // An emoji may be several code points (skin tone, ZWJ, variation selectors):
  // count visible characters.
  let count = 0;
  let joiner = false;
  let lastWasRegional = false;
  for (const rune of trimmed) {
    const code = rune.codePointAt(0);
    // Variation selectors, ZWJ and skin modifiers attach to the previous char.
    if (code === 0xfe0f || code === 0x200d || (code >= 0x1f3fb && code <= 0x1f3ff)) {
      // ZWJ joins the next char too: 👨‍💻 is one.
      if (code === 0x200d) joiner = true;
      continue;
    }
    // Whitespace must not make 😄 two characters.
    if (code === 0x20 || code === 0x0a || code === 0x09) continue;
    if (joiner) {
      // Already joined into the previous one.
      joiner = false;
      continue;
    }
    // Flags are two regional indicators; the second does not count.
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
