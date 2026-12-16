// Models sometimes fall into repetition (decoding degradation). Can't fix the model;
// abort the turn before the screen floods.
export const WINDOW_CHARS = 3000;
export const SAMPLE_CHARS = 24;
export const REPEAT_LIMIT = 6;

/**
 * Look at the tail only: sample the last 24 chars and count in the last 3000.
 *
 * Six repeats of 24 chars is virtually impossible in normal text; degeneration hits
 * within a couple hundred chars.
 */
export function createRepetitionGuard({ window = WINDOW_CHARS, sample = SAMPLE_CHARS, limit = REPEAT_LIMIT } = {}) {
  let text = '';
  return {
    push(chunk) {
      if (typeof chunk !== 'string' || !chunk) return false;
      text = `${text}${chunk}`.slice(-window);
      if (text.length < sample * limit) return false;
      const needle = text.slice(-sample);
      let count = 0;
      let index = 0;
      while ((index = text.indexOf(needle, index)) !== -1) {
        count += 1;
        if (count >= limit) return true;
        index += 1;
      }
      return false;
    },
    reset() {
      text = '';
    },
    get length() {
      return text.length;
    },
  };
}
