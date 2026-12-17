/// Line-command grammar for Live.
///
/// One command per line; a line runs the moment its newline arrives, while the
/// model keeps writing. The grammar follows Freefall's planner output (MIT) so
/// ordinary chat models can drive the desktop without native tool calling.

const VERB_ALIASES = {
  doubleclick: 'double', double_click: 'double', dblclick: 'double',
  rightclick: 'click', right_click: 'click',
  mouse_move: 'move', hover: 'move',
  key: 'press', hotkey: 'press', keypress: 'press',
  sleep: 'wait', finish: 'done', write: 'type',
  highlight: 'highlight',
};

const MODIFIERS = new Set(['cmd', 'command', 'ctrl', 'control', 'option', 'alt', 'shift', 'fn']);
const KEY_NAMES = new Set([
  'return', 'enter', 'tab', 'space', 'escape', 'esc', 'backspace', 'delete', 'forwarddelete',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
]);
export const MAX_WAIT_MS = 10000;
export const MAX_TYPE_CHARS = 2000;
export const MAX_LABEL_CHARS = 120;
export const MAX_OPEN_CHARS = 200;
const MAX_COORD = 100000;

const WRAP_MARKS = /^[\s`*_>-]+$/;

/// Smart quotes and full-width punctuation are common in Chinese output.
function normalizePunctuation(text) {
  return text
    .replace(/[\u201c\u201d\u300c\u300d\u300e\u300f\u301d\u301e]/g, '"')
    .replace(/[\u2018\u2019\u3002]/g, ch => (ch === '\u3002' ? '\u3002' : "'"));
}

function stripLeading(line) {
  let out = line.trim();
  // Fenced code blocks and stray bulk markers around the whole reply.
  if (/^```/.test(out)) return '';
  // Bullets, numbering, checkbox markers.
  out = out.replace(/^(?:[-*•]\s+|\d+\s*[.)、]\s+|\(\d+\)\s+|\[[ xX]\]\s+)/, '');
  // Surrounding inline code for the whole line.
  if (out.startsWith('`') && out.endsWith('`') && out.indexOf('`', 1) === out.length - 1) out = out.slice(1, -1);
  return out.trim();
}

function readQuoted(text, start) {
  // Returns { value, end } or null when the closing quote is missing.
  const q = text[start];
  if (q !== '"' && q !== "'") return null;
  let out = '';
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      const next = text[i + 1];
      out += next === 'n' ? '\n' : next === 't' ? '\t' : next;
      i += 2;
      continue;
    }
    if (ch === q) return { value: out, end: i };
    out += ch;
    i += 1;
  }
  return null;
}

const splitArgs = text => text.trim().split(/\s+/).filter(Boolean);

function intOf(token) {
  if (!/^-?\d+$/.test(token)) return null;
  const value = Number(token);
  return Number.isSafeInteger(value) ? value : null;
}

/// Normalize numeric punctuation behind a verb: `(10, 20)` → `10 20`.
function numberTail(rest) {
  let out = rest.trim();
  if (out.startsWith('(') && out.endsWith(')') && readQuoted(out, 0) === null) out = out.slice(1, -1);
  // Commas between bare numbers only; never inside quotes.
  let quote = null;
  let cleaned = '';
  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    if (quote) {
      cleaned += ch;
      if (ch === '\\' && i + 1 < out.length) { cleaned += out[i + 1]; i += 1; }
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cleaned += ch; continue; }
    if (ch === ',') {
      const prev = cleaned.trimEnd().slice(-1);
      const next = out.slice(i + 1).trimStart().slice(0, 1);
      cleaned += /[\d-]/.test(prev) && /[\d-]/.test(next) ? ' ' : ch;
    } else cleaned += ch;
  }
  return cleaned.replace(/\s+/g, ' ').trim();
}

const isBare = line => WRAP_MARKS.test(line) && line.trim().length > 0;

/// Parse one line. Returns:
///   { command }  executed/queued
///   { error }    rejected; goes back to the model as feedback
///   null         prose (not a command) — ignored
export function parseLine(rawLine, { width = null, height = null } = {}) {
  const raw = typeof rawLine === 'string' ? rawLine : '';
  const normalized = normalizePunctuation(raw);
  const line = stripLeading(normalized);
  if (!line) return null;
  // A whole reply sometimes arrives wrapped in one fence: skip literal fence lines only.
  if (/^```[a-z]*$/i.test(line)) return null;
  if (isBare(line)) return null;
  let verbRaw;
  let rest;
  const call = /^([a-z_]+)\s*\(([\s\S]*)\)\s*$/i.exec(line);
  if (call) {
    verbRaw = call[1].toLowerCase();
    rest = call[2].trim();
  } else {
    const firstSpace = line.search(/\s/);
    verbRaw = (firstSpace < 0 ? line : line.slice(0, firstSpace)).toLowerCase();
    rest = firstSpace < 0 ? '' : line.slice(firstSpace + 1).trim();
  }
  const verb = VERB_ALIASES[verbRaw] || verbRaw;

  const fail = reason => ({ error: `${verb}: ${reason}` });
  const inBounds = (x, y) => {
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return false;
    if (x < 0 || y < 0 || x > MAX_COORD || y > MAX_COORD) return false;
    if (width !== null && height !== null && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      return x <= Math.round(width) && y <= Math.round(height);
    }
    return true;
  };

  switch (verb) {
    case 'click': {
      const t = splitArgs(numberTail(rest));
      if (t.length < 2) return fail('need X Y');
      const x = intOf(t[0]), y = intOf(t[1]);
      if (!inBounds(x, y)) return fail('coordinates out of range');
      let button = 'left'; let count = 1; let i = 2;
      if (['left', 'right', 'middle'].includes(t[i])) { button = t[i]; i += 1; }
      if (t[i] && /^x\d+$/.test(t[i])) { count = Math.min(5, Number(t[i].slice(1)) || 1); i += 1; }
      if (i < t.length) return fail('unexpected trailing words');
      return { command: { verb: 'click', x, y, button, count } };
    }
    case 'double': {
      const t = splitArgs(numberTail(rest));
      if (t.length !== 2) return fail('need X Y');
      const x = intOf(t[0]), y = intOf(t[1]);
      if (!inBounds(x, y)) return fail('coordinates out of range');
      return { command: { verb: 'double', x, y } };
    }
    case 'move': {
      const t = splitArgs(numberTail(rest));
      if (t.length !== 2) return fail('need X Y');
      const x = intOf(t[0]), y = intOf(t[1]);
      if (!inBounds(x, y)) return fail('coordinates out of range');
      return { command: { verb: 'move', x, y } };
    }
    case 'drag': {
      const t = splitArgs(numberTail(rest));
      if (t.length !== 4) return fail('need X1 Y1 X2 Y2');
      const [x1, y1, x2, y2] = t.map(intOf);
      if (![x1, y1, x2, y2].every(v => v !== null)) return fail('bad coordinates');
      if (!inBounds(x1, y1) || !inBounds(x2, y2)) return fail('coordinates out of range');
      return { command: { verb: 'drag', fromX: x1, fromY: y1, toX: x2, toY: y2 } };
    }
    case 'scroll': {
      const t = splitArgs(numberTail(rest));
      if (t.length !== 4) return fail('need X Y DX DY');
      const [x, y, dx, dy] = t.map(intOf);
      if ([x, y, dx, dy].some(v => v === null)) return fail('bad numbers');
      if (!inBounds(x, y)) return fail('coordinates out of range');
      if (Math.abs(dx) > 10000 || Math.abs(dy) > 10000) return fail('scroll too far');
      return { command: { verb: 'scroll', x, y, dx, dy } };
    }
    case 'type': {
      // `type #N "text"` types into accessibility element #N from the current
      // window table; plain `type "text"` types into the focused field.
      const target = /^#(\d+)\s+([\s\S]+)$/.exec(rest.trim());
      if (target) {
        const string = readQuoted(target[2].trim(), 0);
        if (!string || target[2].trim().slice(string.end + 1).trim()) return fail('need one quoted string');
        if (!string.value) return fail('empty text');
        if (Array.from(string.value).length > MAX_TYPE_CHARS) return fail('text too long');
        return { command: { verb: 'el_type', index: Number(target[1]), text: string.value } };
      }
      const string = readQuoted(rest, 0);
      if (!string || rest.slice(string.end + 1).trim()) return fail('need one quoted string');
      if (!string.value) return fail('empty text');
      if (Array.from(string.value).length > MAX_TYPE_CHARS) return fail('text too long');
      return { command: { verb: 'type', text: string.value } };
    }
    case 'bg_list': {
      if (rest.trim()) return fail('bg_list takes no arguments');
      return { command: { verb: 'bg_list' } };
    }
    case 'bg_delegate': {
      const string = readQuoted(rest, 0);
      if (!string || rest.slice(string.end + 1).trim()) return fail('need one quoted task');
      if (!string.value.trim()) return fail('empty task');
      if (Array.from(string.value).length > 1200) return fail('task too long');
      return { command: { verb: 'bg_delegate', text: string.value.trim() } };
    }
    case 'bg_append': {
      const first = readQuoted(rest, 0);
      if (!first) return fail('need quoted job id and requirement');
      const after = rest.slice(first.end + 1).trimStart();
      const second = readQuoted(after, 0);
      if (!second || after.slice(second.end + 1).trim()) return fail('need quoted job id and requirement');
      if (!first.value.trim() || !second.value.trim()) return fail('empty argument');
      if (first.value.length > 80 || Array.from(second.value).length > 1000) return fail('argument too long');
      return { command: { verb: 'bg_append', id: first.value.trim(), text: second.value.trim() } };
    }
    case 'bg_cancel': {
      const string = readQuoted(rest, 0);
      const id = string ? string.value.trim() : rest.trim();
      if (!id) return fail('need job id');
      if (string && rest.slice(string.end + 1).trim()) return fail('unexpected trailing words');
      if (!/^[A-Za-z0-9._-]{1,100}$/.test(id)) return fail('bad job id');
      return { command: { verb: 'bg_cancel', id } };
    }
    case 'say':
    case 'note':
    case 'done': {
      const string = readQuoted(rest, 0);
      if (!string || rest.slice(string.end + 1).trim()) return fail('need one quoted string');
      if (Array.from(string.value).length > (verb === 'done' ? 2000 : 1200)) return fail('text too long');
      return { command: { verb, text: string.value } };
    }
    case 'press': {
      if (!rest) return fail('need a key');
      if (!rest.includes('+')) {
        const element = /^#(\d+)$/.exec(rest.trim());
        if (element) return { command: { verb: 'el_press', index: Number(element[1]) } };
      }
      const keys = rest.split('+').map(part => part.trim().toLowerCase()).filter(Boolean);
      if (!keys.length || keys.length > 4) return fail('bad key combo');
      const bad = keys.some(key => !(MODIFIERS.has(key) || KEY_NAMES.has(key) || /^[a-z0-9]$/.test(key)));
      if (bad) return fail('unknown key');
      return { command: { verb: 'press', keys } };
    }
    case 'hold':
    case 'release': {
      const what = rest.trim().toLowerCase() || 'mouse';
      if (what === 'mouse' || ['left', 'right', 'middle'].includes(what)) {
        return { command: { verb, what: 'mouse', button: what === 'mouse' ? 'left' : what } };
      }
      if (verb === 'hold' || verb === 'release') {
        if (!MODIFIERS.has(what) && !KEY_NAMES.has(what)) return fail('unknown key');
        return { command: { verb, what: 'key', key: what } };
      }
      return fail('bad argument');
    }
    case 'wait': {
      const ms = intOf(rest);
      if (ms === null || ms < 0 || ms > MAX_WAIT_MS) return fail('wait range 0-10000ms');
      return { command: { verb: 'wait', ms } };
    }
    case 'open': {
      const string = readQuoted(rest, 0);
      const target = string ? string.value.trim() : rest.trim();
      if (!target || target.length > MAX_OPEN_CHARS) return fail('need an app, folder or URL');
      if (string && rest.slice(string.end + 1).trim()) return fail('unexpected trailing words');
      return { command: { verb: 'open', target } };
    }
    case 'point': {
      const t = splitArgs(numberTail(rest));
      if (t.length < 2) return fail('need X Y');
      const x = intOf(t[0]), y = intOf(t[1]);
      if (!inBounds(x, y)) return fail('coordinates out of range');
      let restText = rest;
      // label is optional quoted text after the numbers
      const numIdx = numberTail(rest).search(/["']/);
      let label = '';
      if (numIdx >= 0) {
        const quoted = readQuoted(numberTail(rest), numIdx);
        if (quoted && !numberTail(rest).slice(quoted.end + 1).trim()) label = quoted.value.slice(0, MAX_LABEL_CHARS);
      }
      void restText;
      return { command: { verb: 'point', x, y, label } };
    }
    case 'box': {
      const t = splitArgs(numberTail(rest));
      if (t.length < 4) return fail('need X Y W H');
      const [x, y, w, h] = t.slice(0, 4).map(intOf);
      if ([x, y, w, h].some(v => v === null) || w <= 0 || h <= 0) return fail('bad rectangle');
      if (!inBounds(x, y) || !inBounds(x + w, y + h)) return fail('rectangle out of range');
      const quoted = rest.match(/["']([^"']*)["']\s*$/);
      return { command: { verb: 'box', x, y, w, h, label: quoted ? quoted[1].slice(0, MAX_LABEL_CHARS) : '' } };
    }
    case 'highlight': {
      const t = splitArgs(numberTail(rest));
      if (t.length < 4) return fail('need X Y W H');
      const [x, y, w, h] = t.slice(0, 4).map(intOf);
      if ([x, y, w, h].some(v => v === null) || w <= 0 || h <= 0) return fail('bad rectangle');
      return { command: { verb: 'highlight', x, y, w, h } };
    }
    case 'circle': {
      const t = splitArgs(numberTail(rest));
      if (t.length < 3) return fail('need X Y R');
      const [x, y, r] = t.slice(0, 3).map(intOf);
      if ([x, y, r].some(v => v === null) || r <= 0) return fail('bad circle');
      return { command: { verb: 'circle', x, y, r } };
    }
    case 'arrow': {
      const t = splitArgs(numberTail(rest));
      if (t.length < 4) return fail('need X1 Y1 X2 Y2');
      const [x1, y1, x2, y2] = t.slice(0, 4).map(intOf);
      if ([x1, y1, x2, y2].some(v => v === null)) return fail('bad arrow');
      const quoted = rest.match(/["']([^"']*)["']\s*$/);
      return { command: { verb: 'arrow', x1, y1, x2, y2, label: quoted ? quoted[1].slice(0, MAX_LABEL_CHARS) : '' } };
    }
    case 'clear':
      return { command: { verb: 'clear' } };
    default:
      return null;
  }
}

/// Incremental line parser for a streamed reply: each newline completes one line.
export class LineParser {
  constructor(options = {}) {
    this.options = options;
    this.includeProse = options.includeProse === true;
    this.buffer = '';
  }

  _parse(line) {
    const parsed = parseLine(line, this.options);
    if (parsed) return parsed;
    if (!this.includeProse) return null;
    const trimmed = String(line ?? '').trim();
    if (!trimmed || /^```/.test(trimmed)) return null;
    return { prose: trimmed };
  }

  feed(chunk) {
    this.buffer += String(chunk ?? '');
    const out = [];
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      const parsed = this._parse(line);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  flush() {
    const rest = this.buffer;
    this.buffer = '';
    if (!rest.trim()) return [];
    const parsed = this._parse(rest);
    return parsed ? [parsed] : [];
  }
}

/// Parse a complete reply (tests, offline replay).
export function parseAll(text, options = {}) {
  const parser = new LineParser(options);
  return [...parser.feed(`${String(text ?? '')}\n`), ...parser.flush()];
}

export function describeCommand(cmd) {
  if (!cmd || typeof cmd !== 'object') return '';
  switch (cmd.verb) {
    case 'click': return `click(${cmd.x},${cmd.y}${cmd.button !== 'left' ? `,${cmd.button}` : ''}${cmd.count > 1 ? `,x${cmd.count}` : ''})`;
    case 'double': return `double(${cmd.x},${cmd.y})`;
    case 'move': return `move(${cmd.x},${cmd.y})`;
    case 'drag': return `drag(${cmd.fromX},${cmd.fromY}->${cmd.toX},${cmd.toY})`;
    case 'scroll': return `scroll(${cmd.x},${cmd.y},${cmd.dx},${cmd.dy})`;
    case 'type': return `type(${JSON.stringify(cmd.text)})`;
    case 'el_press': return `press(#${cmd.index})`;
    case 'el_type': return `type(#${cmd.index},${JSON.stringify(cmd.text)})`;
    case 'press': return `press(${cmd.keys.join('+')})`;
    case 'hold': return `hold(${cmd.what}${cmd.button ? ':' + cmd.button : ''}${cmd.key ? ':' + cmd.key : ''})`;
    case 'release': return `release(${cmd.what}${cmd.button ? ':' + cmd.button : ''}${cmd.key ? ':' + cmd.key : ''})`;
    case 'wait': return `wait(${cmd.ms})`;
    case 'say': return `say(${JSON.stringify(cmd.text)})`;
    case 'done': return `done(${JSON.stringify(cmd.text)})`;
    case 'note': return `note(${JSON.stringify(cmd.text)})`;
    case 'bg_delegate': return `bg_delegate(${JSON.stringify(cmd.text)})`;
    case 'bg_list': return 'bg_list()';
    case 'bg_append': return `bg_append(${JSON.stringify(cmd.id)},${JSON.stringify(cmd.text)})`;
    case 'bg_cancel': return `bg_cancel(${JSON.stringify(cmd.id)})`;
    case 'open': return `open(${JSON.stringify(cmd.target)})`;
    case 'point': return `point(${cmd.x},${cmd.y})`;
    case 'box': return `box(${cmd.x},${cmd.y},${cmd.w},${cmd.h})`;
    case 'highlight': return `highlight(${cmd.x},${cmd.y},${cmd.w},${cmd.h})`;
    case 'circle': return `circle(${cmd.x},${cmd.y},${cmd.r})`;
    case 'arrow': return `arrow(${cmd.x1},${cmd.y1}->${cmd.x2},${cmd.y2})`;
    case 'clear': return 'clear()';
    default: return `${cmd.verb}()`;
  }
}
