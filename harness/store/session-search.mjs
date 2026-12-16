import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { stripTurnContext, stripImageDimensionNote } from '../agent/turn-context.mjs';

/// Plain text in a message. Same extraction as projection: text blocks only;
/// tool calls, reasoning and images are not said.
const textOf = content => (typeof content === 'string' ? content
  : Array.isArray(content)
    ? content.filter(block => block && block.type === 'text').map(block => String(block.text ?? '')).join('\n')
    : '');

/// What the bubble actually shows: the per-turn context blocks in user messages
/// are internal; searching them matches words the user never typed.
const bubbleText = text => stripImageDimensionNote(stripTurnContext(text));

/// A little around the hit: too short loses context, too long fills the row.
export function snippetAround(text, at, length) {
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + length + 60);
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/// Find one string inside one session file.
///
/// Two passes on purpose: a literal substring test on the raw JSON line is
/// orders of magnitude cheaper than decoding it, and a session file can hold
/// megabytes of image payload per line. Only the lines that mention the needle
/// are worth JSON.parse. The line test is necessary but not sufficient — it can
/// hit inside base64 or tool output — so the real match is decided again on the
/// text the person actually saw.
///
/// `limit` caps hits per session; `deadline` (epoch ms) is the caller's total
/// budget, and running out of it is reported as `partial` instead of silently
/// returning a short list.
export async function searchSessionFile(path, needle, { limit = 3, deadline = Infinity } = {}) {
  const lower = needle.toLowerCase();
  // Case-insensitive pass only when latin letters are present; Chinese compares literally.
  const caseFold = /[a-z]/i.test(needle);
  const mentions = raw => (caseFold ? raw.toLowerCase().includes(lower) : raw.includes(needle));
  const hits = [];
  let partial = false;
  const stream = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const raw of lines) {
      if (hits.length >= limit) break;
      if (Date.now() > deadline) {
        partial = true;
        break;
      }
      if (!raw || !mentions(raw)) continue;
      let entry;
      try {
        entry = JSON.parse(raw);
      } catch {
        continue;
      }
      if (entry?.type !== 'message') continue;
      const role = entry.message?.role;
      if (role !== 'user' && role !== 'assistant') continue;
      // Collapse newlines to spaces before computing offsets so snippets never break
      // on \n.
      const flat = bubbleText(textOf(entry.message.content)).replace(/\s+/g, ' ').trim();
      const at = flat.toLowerCase().indexOf(lower);
      if (at < 0) continue;
      hits.push({
        messageId: typeof entry.id === 'string' ? entry.id : null,
        role,
        snippet: snippetAround(flat, at, needle.length),
        at: typeof entry.timestamp === 'string' ? entry.timestamp : null,
      });
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  return { hits, partial };
}
