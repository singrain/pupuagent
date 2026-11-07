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
