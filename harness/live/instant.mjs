/// Deterministic local commands: the ones users say a hundred times a day
/// ("scroll down", "next tab", "zoom in") run without a model call, through the
/// same safety gate and actuator as a planned command.

const KEY_ALIASES = {
  回车: 'return', 换行: 'return', 空格: 'space', 退格: 'backspace', 删除: 'delete',
  制表: 'tab', 制表符: 'tab', 退出: 'escape', esc: 'escape', 加号: '=', 减号: '-',
  '＝': '=', '－': '-',
};
const KEY_NAMES = new Set([
  'return', 'enter', 'tab', 'space', 'escape', 'backspace', 'delete', 'forwarddelete',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12', 'fn',
]);
const MODIFIER_ALIASES = {
  cmd: 'cmd', command: 'cmd', '⌘': 'cmd',
  ctrl: 'ctrl', control: 'ctrl', 控制: 'ctrl',
  option: 'option', alt: 'option', '⌥': 'option',
  shift: 'shift', 上档: 'shift',
};

function keyTokens(part) {
  const token = String(part).trim().toLowerCase().replace(/^[+＋]/, '').replace(/[+＋]$/, '');
  if (!token) return null;
  if (MODIFIER_ALIASES[token]) return MODIFIER_ALIASES[token];
  if (KEY_ALIASES[token]) return KEY_ALIASES[token];
  if (/^[a-z0-9]$/.test(token)) return token;
  if (KEY_NAMES.has(token)) return token === 'enter' ? 'return' : token;
  return null;
}

export function parseChord(text) {
  const cleaned = String(text || '').trim()
    .replace(/^(按一下|按|按下|press)\s*/i, '')
    .replace(/[。.!！]+$/, '')
    .replace(/加/g, '+')
    .replace(/\s*\+\s*/g, '+');
  if (!cleaned) return null;
  const parts = /\+/.test(cleaned) ? cleaned.split('+') : cleaned.split(/\s+/);
  const keys = parts.map(keyTokens);
  if (keys.some(key => key === null) || !keys.length || keys.length > 4) return null;
  return keys;
}

const SCROLL_DIRECTIONS = [
  { direction: 'down', sign: 1, pattern: /(?:向下|往下|向下滚动|往下滚动|向下滚|往下滚|下滑|往下滑|滚下去|向下滑|往下翻)/ },
  { direction: 'up', sign: -1, pattern: /(?:向上|往上|向上滚动|往上滚动|向上滚|往上滚|上滑|往上滑|滚上去|向上滑|往上翻)/ },
  { direction: 'right', axis: 'x', sign: 1, pattern: /(?:向右滚|往右滚|向右滑|往右滑)/ },
  { direction: 'left', axis: 'x', sign: -1, pattern: /(?:向左滚|往左滚|向左滑|往左滑)/ },
];

/// Returns a plan or null when the sentence is not an instant command.
/// Plans:
///   { name, commands: [...] }             ready to run
///   { name, pointer: {button,count} }     needs the pointer position
///   { name, repeatScroll: 'more'|'half' } repeat the last scroll
export function instantCommand(rawText) {
  const text = String(rawText || '').trim().replace(/^[，,。.\s]+|[，,。.\s!！?？]+$/g, '');
  if (!text || text.length > 80) return null;
  const lower = text.toLowerCase();

  // Scroll.
  if (/^(?:again|a little more|more|再来一次|再来|再往下一点|再往下|再往上一点|再多一点)$/.test(lower)) {
    return { name: 'repeat-scroll', repeatScroll: /more|一点/.test(lower) ? 'more' : 'half' };
  }
  if (/^(?:scroll(\s+up|\s+down)?|(?:滚动|滚)(?:一屏|一点|一下|\d+\s*(?:px|像素|行)?)?)$/.test(lower)
    || SCROLL_DIRECTIONS.some(entry => entry.pattern.test(text))) {
    const hit = SCROLL_DIRECTIONS.find(entry => entry.pattern.test(text)) || { direction: 'down', sign: 1 };
    const axis = hit.axis || 'y';
    let amount = 400;
    const digit = /(\d+)\s*(?:px|像素|行)?/.exec(text);
    if (digit) amount = Math.min(1200, Math.max(40, Number(digit[1])));
    else if (/一屏|一整个?页/.test(text)) amount = 800;
    else if (/一点|一下|稍微/.test(text)) amount = 240;
    if (/a little|a bit/.test(lower)) amount = Math.min(amount, 240);
    return {
      name: `scroll-${hit.direction}`,
      commands: [{ verb: 'scroll', x: null, y: null, dx: axis === 'x' ? hit.sign * amount : 0, dy: axis === 'y' ? hit.sign * amount : 0 }],
    };
  }

  // Tabs and zoom.
  if (/^(?:next tab|下一[个]?标签[页]?)$/.test(lower)) return { name: 'next-tab', commands: [{ verb: 'press', keys: ['ctrl', 'tab'] }] };
  if (/^(?:prev(?:ious)? tab|上一[个]?标签[页]?)$/.test(lower)) return { name: 'prev-tab', commands: [{ verb: 'press', keys: ['ctrl', 'shift', 'tab'] }] };
  if (/^(?:zoom in|放大)$/.test(lower)) return { name: 'zoom-in', commands: [{ verb: 'press', keys: ['cmd', '='] }] };
  if (/^(?:zoom out|缩小)$/.test(lower)) return { name: 'zoom-out', commands: [{ verb: 'press', keys: ['cmd', '-'] }] };
  if (/^(?:reset zoom|重置缩放|恢复缩放)$/.test(lower)) return { name: 'zoom-reset', commands: [{ verb: 'press', keys: ['cmd', '0'] }] };

  // Pointer clicks.
  if (/^(?:双击|double[ -]?click)$/.test(lower)) return { name: 'double-click', pointer: { button: 'left', count: 2 } };
  if (/^(?:右键|右击|right[ -]?click)$/.test(lower)) return { name: 'right-click', pointer: { button: 'right', count: 1 } };
  if (/^(?:点击|单击|点一下|点这儿|点这里|click)$/.test(lower)) return { name: 'click', pointer: { button: 'left', count: 1 } };

  // Typing.
  const typeMatch = /^(?:输入|打字|键入|填入)\s*(.+)$/.exec(text) || /^type\s+(".*"|'.*'|\S.*)$/i.exec(text);
  if (typeMatch) {
    let value = typeMatch[1].trim();
    const quoted = /^(["'“”‘’])([\s\S]*)(["'“”‘’])$/.exec(value);
    if (quoted) value = quoted[2];
    if (value) return { name: 'type', commands: [{ verb: 'type', text: value.slice(0, 2000) }] };
  }

  // Explicit key chords.
  const pressMatch = /^(?:按|按下|按一下|press)\s*(.+)$/i.exec(text);
  if (pressMatch) {
    const keys = parseChord(pressMatch[1]);
    if (keys) return { name: 'press', commands: [{ verb: 'press', keys }] };
  }

  // Open an app, folder or link.
  const openMatch = /^打开\s*(.+)$/.exec(text) || /^open\s+(".*"|'.*'|.+)$/i.exec(text);
  if (openMatch) {
    let target = openMatch[1].trim().replace(/^["'“”‘’]|["'“”‘’]$/g, '');
    if (target.startsWith('www.')) target = `https://${target}`;
    // "打开 x tab / 打开这个页面" is a tab/window switch, not an application
    // name. Leave it to the planner, which can read the tab list and use
    // keyboard/AX switching instead of `/usr/bin/open -a`.
    const tabLike = /\b(?:tab|tabs|page)\b|标签页?|页面|窗口/i.test(target);
    if (target && target.length <= 200 && !tabLike) return { name: 'open', commands: [{ verb: 'open', target }] };
  }

  return null;
}
