// The per-turn block that carries everything which changes between requests: authorized folders,
// the effective tool registry, the clock and the recalled memories. It travels at the end of the
// user turn instead of inside the system prompt, because provider prefix caching is decided by the
// first token that differs — the same content in the system prompt billed the whole conversation at
// miss price on every call.
//
// Marked so the chat reader can drop it: the user asked a question, they did not write this.

export const CONTEXT_OPEN = '[PUPU-CONTEXT]';
export const CONTEXT_CLOSE = '[/PUPU-CONTEXT]';

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const block = new RegExp(`\\n*${escape(CONTEXT_OPEN)}[\\s\\S]*?${escape(CONTEXT_CLOSE)}`, 'g');

/** Remove the internal block. Text without the marker is returned untouched. */
export function stripTurnContext(text) {
  const value = String(text ?? '');
  if (!value.includes(CONTEXT_OPEN)) return value;
  return value.replace(block, '').trimEnd();
}

// When an image is scaled the SDK inserts a size note ([Image: original 2120x1520,
// displayed at 2000x1434. Multiply coordinates by 1.06 ...]). It is for the model,
// not typed by the user.
//
// Keeping it is worse than ugly: the interface inserts the message optimistically
// with the original text; after storage the text differs, role+text alignment fails
// and the sentence is appended again on every refresh. Only big images (>2000px) get it.
const DIMENSION_NOTE = /\s*\[Image: original \d+x\d+, displayed at \d+x\d+\.[^\]]*\]/g;

export function stripImageDimensionNote(text) {
  const value = String(text ?? '');
  if (!value.includes('[Image: original')) return value;
  return value.replace(DIMENSION_NOTE, '').trimEnd();
}
