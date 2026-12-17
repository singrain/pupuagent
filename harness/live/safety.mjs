/// Live safety gate: only what cannot be undone asks first.
///
/// v1 mirrors Freefall's always-confirm rules that do not need the accessibility
/// tree: sending, deleting files, closing/quitting, typing a line break (Return
/// inside typed text can send). Everything else runs without a prompt. A
/// missing answer is a refusal — never a silent allow.

const DELETE_COMBOS = [
  new Set(['cmd', 'delete']),
  new Set(['cmd', 'shift', 'delete']),
  new Set(['cmd', 'option', 'delete']),
  new Set(['cmd', 'backspace']),
];
const SEND_COMBOS = [
  new Set(['cmd', 'return']),
  new Set(['cmd', 'enter']),
];
const CLOSE_COMBOS = [
  new Set(['cmd', 'q']),
  new Set(['cmd', 'w']),
];

const renameKey = key => {
  const k = String(key || '').toLowerCase();
  if (k === 'command') return 'cmd';
  if (k === 'control') return 'ctrl';
  if (k === 'alt') return 'option';
  if (k === 'esc') return 'escape';
  if (k === 'enter') return 'return';
  return k;
};
const sameSet = (keys, expected) => keys.length === expected.size && keys.every(key => expected.has(renameKey(key)));

/// Buttons whose own name says pressing them sends, deletes or commits
/// something. An element press on one asks first (Freefall's gate floor).
const RISKY_LABEL = /(delete|remove|trash|erase|send|submit|post|reply|pay|purchase|buy|checkout|sign in|login|logout|quit|close|删除|移除|清空|发送|提交|发布|回复|支付|付款|购买|下单|确认|确定|登录|退出|关闭)/i;

/// A URL or a single ASCII token typed into an address/search bar is navigation,
/// not a message being sent — Return there needs no confirmation. Sentences and
/// anything with CJK still ask.
function isNavigationLike(text) {
  const value = String(text || '').trim();
  if (!value || value.length > 120 || /\s/.test(value)) return false;
  return /^[\x21-\x7e]+$/.test(value);
}

/// A newline inside `type` is only treated as navigation when the typed text is
/// clearly a URL (scheme or dotted host): a bare word plus newline could send a
/// chat message.
function isUrlLike(text) {
  const value = String(text || '').trim();
  if (!value || value.length > 120 || /\s/.test(value)) return false;
  return /^(?:https?:\/\/|www\.)/i.test(value) || /^[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/.test(value);
}

/// Context: { lastTyped: boolean } — true when the previous command in this run typed text.
export function assessCommand(cmd, context = {}) {
  if (!cmd || typeof cmd !== 'object') return { verdict: 'allow' };
  const confirm = (why, title, detail) => ({ verdict: 'confirm', why, title, detail });
  switch (cmd.verb) {
    case 'type':
    case 'el_type': {
      const text = String(cmd.text || '');
      if (/[\r\n]/.test(text)) {
        // A trailing newline after a URL/short ASCII token is address-bar
        // navigation (the newline presses Return), not a message being sent.
        if (isUrlLike(text.replace(/[\r\n]+$/g, ''))) return { verdict: 'allow' };
        return confirm('type-newline', '要输入包含换行的文字吗？', '换行可能会直接发送内容。确认后才会输入。');
      }
      return { verdict: 'allow' };
    }
    case 'press': {
      const keys = (cmd.keys || []).map(renameKey);
      if (SEND_COMBOS.some(combo => sameSet(keys, combo))) {
        return confirm('send-shortcut', '要发送吗？', `按下 ${keys.join('+')} 可能会把内容发送出去。`);
      }
      if (DELETE_COMBOS.some(combo => sameSet(keys, combo))) {
        return confirm('delete-shortcut', '要删除吗？', `按下 ${keys.join('+')} 会把内容移到废纸篓或直接删除。`);
      }
      if (CLOSE_COMBOS.some(combo => sameSet(keys, combo))) {
        return confirm('close-shortcut', '要关闭吗？', `按下 ${keys.join('+')} 会关闭当前窗口或退出应用。`);
      }
      if (keys.length === 1 && keys[0] === 'return' && context.lastTyped) {
        if (isNavigationLike(context.lastTypedText)) return { verdict: 'allow' };
        return confirm('return-after-type', '要按下回车吗？', '刚输入的文字可能被直接发送或提交。');
      }
      return { verdict: 'allow' };
    }
    case 'open': {
      const target = String(cmd.target || '');
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^https?:/i.test(target) && !/^mailto:/i.test(target)) {
        return confirm('open-scheme', '要打开这个链接吗？', `目标不是普通网页：${target.slice(0, 80)}`);
      }
      return { verdict: 'allow' };
    }
    case 'el_press': {
      const label = String(context.elementLabel || '').trim();
      if (label && RISKY_LABEL.test(label)) {
        return confirm('risky-element', `要按「${label.slice(0, 24)}」吗？`, '这个按钮可能发送、删除、提交或确认内容。');
      }
      return { verdict: 'allow' };
    }
    case 'drag':
    case 'scroll':
    case 'move':
    case 'double':
    case 'click':
    case 'wait':
    case 'say':
    case 'done':
    case 'note':
    case 'point':
    case 'box':
    case 'circle':
    case 'arrow':
    case 'highlight':
    case 'clear':
    case 'hold':
    case 'release':
      return { verdict: 'allow' };
    default:
      return { verdict: 'deny', why: 'unknown-command' };
  }
}

export function confirmPrompt(assessment) {
  return {
    title: assessment.title || '确认这一步吗？',
    detail: assessment.detail || '',
    why: assessment.why || 'confirm',
  };
}
