// Models sometimes fall into repetition (decoding degradation). Can't fix the model;
// abort the turn before the screen floods.
export const WINDOW_CHARS = 3000;
export const SAMPLE_CHARS = 24;
export const REPEAT_LIMIT = 6;
export const MAX_PERIOD_CHARS = 500;
const MAX_TABLE_SEPARATOR_CHARS = 1000;

/// A wide GFM table's delimiter row is naturally repeated punctuation:
/// `|----|----|----|----|----|----`. It is structure, not a decoding loop.
/// Only exempt a repeated tail entirely inside one reasonable separator line;
/// repeated whole lines (with newlines) and runaway separator lines still stop.
function isMarkdownTableSeparatorTail(value, span) {
  if (value.slice(-span).includes('\n')) return false;
  const line = value.slice(value.lastIndexOf('\n') + 1);
  if (line.length > MAX_TABLE_SEPARATOR_CHARS) return false;
  let pipes = 0;
  for (const char of line) {
    if (char === '|') pipes += 1;
    else if (char !== ' ' && char !== '\t' && char !== ':' && char !== '-' && char !== '\r') return false;
  }
  return pipes >= 2 && line.includes('-');
}

/// Detect real decoding loops, not repeated cells in structured output.
///
/// The previous version counted the same 24-char needle anywhere in a 3000-char
/// window. A normal table whose rows share a prompt/spec cell (for example many
/// "Photorealistic 1:1 lifestyle photo..." rows) hit that count at row 10 and
/// was wrongly aborted as repetitive output. A real loop repeats the *whole*
/// block back-to-back, so require the tail itself to be consecutive identical
/// blocks for `limit` repeats.
function isRepeatedTail(value, { limit, maxPeriod }) {
  const upper = Math.min(maxPeriod, Math.floor(value.length / limit));
  for (let period = 1; period <= upper; period += 1) {
    if (value.length < period * limit) continue;
    // Quick reject: adjacent blocks must share their last character.
    if (value[value.length - 1] !== value[value.length - 1 - period]) continue;
    let repeated = true;
    const span = (limit - 1) * period;
    for (let i = value.length - 1; i >= value.length - span; i -= 1) {
      if (value[i] !== value[i - period]) { repeated = false; break; }
    }
    if (repeated) {
      if (isMarkdownTableSeparatorTail(value, period * limit)) continue;
      return true;
    }
  }
  return false;
}

export function createRepetitionGuard({ window = WINDOW_CHARS, sample: _sample = SAMPLE_CHARS, limit = REPEAT_LIMIT, maxPeriod = MAX_PERIOD_CHARS } = {}) {
  let text = '';
  return {
    push(chunk) {
      if (typeof chunk !== 'string' || !chunk) return false;
      text = `${text}${chunk}`.slice(-window);
      if (text.length < limit) return false;
      return isRepeatedTail(text, { limit, maxPeriod });
    },
    reset() {
      text = '';
    },
    get length() {
      return text.length;
    },
  };
}
