import { OVERLAY_VERBS, CONTROL_VERBS, BACKGROUND_VERBS } from './capabilities.mjs';

/// Remove things that should never be read aloud: code, links, markdown marks,
/// HTML tags and coordinate/protocol punctuation. The model is told to speak
/// plainly; this is the safety net.
export function stripMarkdownForSpeech(input) {
  let text = String(input ?? '');
  text = text.replace(/```[\s\S]*?(?:```|$)/g, ' ');
  text = text.replace(/`([^`]*)`/g, '$1');
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/^\s*[-*•]\s+/gm, '');
  text = text.replace(/(\*\*|__|~~)/g, '');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/[|>]/g, ' ');
  return text.replace(/\s+/g, ' ').trim();
}

const SENTENCE_END = /[。！？!?；;\n]+|\.(?=\s|$)/g;

function nextSentenceEnd(text, final) {
  SENTENCE_END.lastIndex = 0;
  let match;
  while ((match = SENTENCE_END.exec(text))) {
    // A trailing period may be a decimal point or abbreviation; wait for the
    // next token unless the stream has ended.
    if (!final && match.index + match[0].length === text.length && match[0] === '.') return null;
    return { end: match.index + match[0].length, raw: match[0] };
  }
  return null;
}

/// Turns streaming model text into short, speakable chunks. It holds very
/// short fragments briefly so TTS does not pronounce one-word sentences
/// separately, and caps a very long unpunctuated reply.
export class SpeechChunker {
  constructor({ minChars = 4, maxChars = 180 } = {}) {
    this.minChars = minChars;
    this.maxChars = maxChars;
    this.raw = '';
    this.pending = '';
  }

  push(delta) {
    this.raw += String(delta ?? '');
    return this._extract(false);
  }

  flush() {
    const out = this._extract(true);
    if (this.pending) { out.push(this.pending); this.pending = ''; }
    return out;
  }

  _extract(final) {
    const out = [];
    for (;;) {
      const boundary = nextSentenceEnd(this.raw, final);
      if (boundary) {
        const piece = this.raw.slice(0, boundary.end);
        this.raw = this.raw.slice(boundary.end);
        this._appendSpeech(piece, out);
        continue;
      }
      if (!final && this.raw.length > this.maxChars) {
        // Long unpunctuated text: cut at a natural break or at the cap.
        let cut = this.maxChars;
        const slice = this.raw.slice(0, cut + 1);
        const comma = Math.max(slice.lastIndexOf('，'), slice.lastIndexOf(','), slice.lastIndexOf('、'), slice.lastIndexOf(' '));
        if (comma > Math.floor(this.maxChars * 0.45)) cut = comma + 1;
        this._appendSpeech(this.raw.slice(0, cut), out);
        this.raw = this.raw.slice(cut);
        continue;
      }
      if (final && this.raw) {
        const rest = this.raw;
        this.raw = '';
        this._appendSpeech(rest, out);
      }
      break;
    }
    return out;
  }

  _appendSpeech(raw, out) {
    const clean = stripMarkdownForSpeech(raw);
    if (!clean) return;
    if (this.pending && /[A-Za-z0-9]$/.test(this.pending) && /^[A-Za-z0-9]/.test(clean)) {
      this.pending += ' ';
    }
    this.pending += clean;
    if (this.pending.length >= this.minChars) {
      out.push(this.pending);
      this.pending = '';
    }
  }
}

const ALL_COMMAND_WORDS = new Set([
  ...OVERLAY_VERBS, ...CONTROL_VERBS, ...BACKGROUND_VERBS, 'say', 'note', 'done',
  'doubleclick', 'double_click', 'dblclick', 'rightclick', 'right_click', 'mouse_move',
  'hover', 'key', 'hotkey', 'keypress', 'sleep', 'finish', 'write',
]);

function commandState(text) {
  const leading = text.trimStart();
  if (!leading) return 'prefix';
  const tokenMatch = /^([a-zA-Z_]+)/.exec(leading);
  if (!tokenMatch) return 'prose';
  const token = tokenMatch[1].toLowerCase();
  if (token.length === leading.length) {
    if (ALL_COMMAND_WORDS.has(token)) return 'prefix';
    for (const word of ALL_COMMAND_WORDS) if (word.startsWith(token)) return 'prefix';
    return 'prose';
  }
  if (ALL_COMMAND_WORDS.has(token)) return 'command';
  // A word that could become a command verb while tokens are still arriving.
  if (!/\s/.test(token)) {
    for (const word of ALL_COMMAND_WORDS) if (word.startsWith(token)) return 'prefix';
  }
  return 'prose';
}

/// Parses screen-share replies: ordinary prose is streamed to speech; a
/// standalone overlay line (point/box/circle/arrow/highlight/clear) becomes a
/// draw command. Any other command verb is dropped and never spoken.
export class ScreenReplyParser {
  constructor({ parseLine, onSpeech = () => {}, onCommand = () => {}, onIgnored = () => {} } = {}) {
    this.parseLine = parseLine;
    this.onSpeech = onSpeech;
    this.onCommand = onCommand;
    this.onIgnored = onIgnored;
    this.line = '';
    this.chunker = new SpeechChunker();
  }

  feed(delta) {
    this.line += String(delta ?? '');
    this._drain(false);
  }

  flush() {
    this._drain(true);
    for (const chunk of this.chunker.flush()) this.onSpeech(chunk);
  }

  _speakRaw(raw) {
    for (const chunk of this.chunker.push(raw)) this.onSpeech(chunk);
  }

  _handleCommandLine(raw) {
    const line = raw.trim();
    if (!line) return;
    const parsed = this.parseLine ? this.parseLine(line) : null;
    if (parsed?.command && (OVERLAY_VERBS.has(parsed.command.verb) || BACKGROUND_VERBS.has(parsed.command.verb))) {
      this.onCommand(parsed.command);
      return;
    }
    // A forbidden or malformed command line is never spoken as coordinates.
    this.onIgnored(line.slice(0, 160));
  }

  _drain(final) {
    for (;;) {
      if (this.line.startsWith('\n')) { this.line = this.line.slice(1); continue; }
      const state = commandState(this.line);
      if (state === 'prefix') {
        if (!final) break;
        // An incomplete command-looking prefix is ordinary text at EOF.
        this._speakRaw(this.line);
        this.line = '';
        break;
      }
      if (state === 'command') {
        const nl = this.line.indexOf('\n');
        if (nl < 0) {
          if (!final) break;
          this._handleCommandLine(this.line);
          this.line = '';
          break;
        }
        const raw = this.line.slice(0, nl);
        this.line = this.line.slice(nl + 1);
        this._handleCommandLine(raw);
        continue;
      }
      // Prose line: stream sentences while keeping the unfinished tail.
      const nl = this.line.indexOf('\n');
      if (nl >= 0) {
        const raw = this.line.slice(0, nl + 1);
        this.line = this.line.slice(nl + 1);
        this._speakRaw(raw);
        continue;
      }
      const boundary = nextSentenceEnd(this.line, final);
      if (boundary) {
        this._speakRaw(this.line.slice(0, boundary.end));
        this.line = this.line.slice(boundary.end);
        continue;
      }
      if (!final && this.line.length > 160) {
        this._speakRaw(this.line.slice(0, 160));
        this.line = this.line.slice(160);
        continue;
      }
      if (final && this.line) {
        this._speakRaw(this.line);
        this.line = '';
      }
      break;
    }
  }
}
