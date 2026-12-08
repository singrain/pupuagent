// 模型偶尔会陷入重复：同一句话越写越像，最后刷满整屏。这不是网络或工具的问题，
// 是解码退化。修不了模型，能做的是别让它把屏幕刷爆——检测到就中止这一轮。
export const WINDOW_CHARS = 3000;
export const SAMPLE_CHARS = 24;
export const REPEAT_LIMIT = 6;

/**
 * 只看尾部：取最后 24 个字当样本，看它在最近 3000 字里出现了几次。
 *
 * 24 个字的片段重复 6 次，正常文字几乎不可能出现；而「执行。执行。执行。」这种
 * 退化会在一两百字内就撞线。窗口只留尾部，长回答不会被整篇反复扫描。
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
