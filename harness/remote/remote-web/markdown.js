// Chat and shared boards use the same DOM-only renderer. Never load remote images
// or interpret model or collaborator output as HTML.
function pupuMarkdown(tr) {
function inline(parent, source) {
  for (const piece of source.split(/(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|`[^`]+`)/gi)) {
    const link = piece.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/i);
    if (link) {
      try {
        const url = new URL(link[2]);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
          const a = document.createElement('a');
          a.href = url.href; a.title = url.hostname; a.target = '_blank'; a.rel = 'noopener noreferrer';
          a.textContent = link[1]; parent.append(a); continue;
        }
      } catch { /* An incomplete streamed link remains plain text. */ }
    }
    const bold = piece.startsWith('**') && piece.endsWith('**'), code = piece.startsWith('`') && piece.endsWith('`');
    const node = document.createElement(bold ? 'strong' : code ? 'code' : 'span'); node.textContent = code ? piece.slice(1, -1) : (bold ? piece.slice(2, -2) : piece).replace(/\\\|/g, '|'); parent.append(node);
  }
  return parent;
}
// A table row has to open and close with a pipe; anything else stays ordinary text.
// A backslash-escaped pipe (\|) is content, not a separator: splitting on every pipe dropped the
// rest of a cell, e.g. `echo foo \| grep foo` lost its second half.
function cells(line) {
  const trimmed = String(line).trim();
  if (trimmed.length < 3 || !trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  const body = trimmed.slice(1, -1), row = [];
  let cell = '';
  for (let index = 0; index < body.length; index++) {
    const character = body[index];
    if (character === '\\' && body[index + 1] === '|') { cell += '|'; index += 1; continue; }
    if (character === '|') { row.push(cell.trim()); cell = ''; continue; }
    cell += character;
  }
  row.push(cell.trim());
  return row;
}
function divider(line) { const row = cells(line); return row !== null && row.every(cell => /^:?-{2,}:?$/.test(cell)); }
async function copyPlainText(code, container) {
  let done = false;
  try { await navigator.clipboard.writeText(code); done = true; } catch (_) {}
  // Old or insecure contexts reject the clipboard API: fall back to selection copy.
  if (!done) {
    const area = document.createElement('textarea');
    area.value = code; area.style.position = 'fixed'; area.style.opacity = '0';
    container.append(area); area.select();
    try { done = document.execCommand('copy'); } catch (_) { done = false; }
    area.remove();
  }
  return done;
}
function copyButton(getText, className, label) {
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = className;
  copy.setAttribute('aria-label', label);
  copy.textContent = tr('复制');
  copy.onclick = async () => {
    const code = getText();
    const done = await copyPlainText(code, copy.closest('dialog') || document.body);
    copy.textContent = done ? tr('已复制') : tr('复制失败');
    setTimeout(() => { copy.textContent = tr('复制'); }, 1600);
  };
  return copy;
}
function render(el, text) {
  el.dataset.raw = text;
  el = el.messageBody || el;
  el.replaceChildren();
  const parts = text.split(/```[^\n]*\n([\s\S]*?)```/g);
  for (let index = 0; index < parts.length; index++) {
    if (index % 2) {
      // Code block: a copy button top-right, on hover, always on touch.
      const wrap = document.createElement('div');
      wrap.className = 'code-block';
      const pre = document.createElement('pre');
      pre.textContent = parts[index];
      const copy = copyButton(() => pre.textContent, 'code-copy', tr('复制代码'));
      wrap.append(pre, copy);
      el.append(wrap);
      continue;
    }
    const lines = parts[index].split('\n');
    for (let i = 0; i < lines.length; i++) {
      const head = cells(lines[i]);
      if (head && i + 1 < lines.length && divider(lines[i + 1]) && cells(lines[i + 1]).length === head.length) {
        const table = document.createElement('table'), thead = document.createElement('thead'), tbody = document.createElement('tbody');
        const headRow = document.createElement('tr');
        for (const value of head) { const th = document.createElement('th'); inline(th, value); headRow.append(th); }
        thead.append(headRow); table.append(thead);
        i += 1;
        while (i + 1 < lines.length) {
          const row = cells(lines[i + 1]);
          if (!row) break;
          // Never drop cells silently: an over-wide row means the table is malformed, so it ends
          // here and the original line is shown as text. Narrow rows are padded, as in GFM.
          if (row.length > head.length) break;
          const tr = document.createElement('tr');
          for (let column = 0; column < head.length; column++) { const td = document.createElement('td'); inline(td, row[column] ?? ''); tr.append(td); }
          tbody.append(tr); i += 1;
        }
        table.append(tbody); el.append(table);
        continue;
      }
      const line = lines[i];
      const heading = line.match(/^(#{1,6})\s+/);
      const quote = line.match(/^\s*>\s?/);
      const list = line.match(/^(\s*)([-+*]|\d+[.)])\s+/);
      if (list) {
        const ordered = /^\d/.test(list[2]);
        const group = document.createElement(ordered ? 'ol' : 'ul');
        if (ordered) group.start = parseInt(list[2], 10);
        group.className = 'indent-' + Math.min(3, Math.floor(list[1].length / 2));
        while (i < lines.length) {
          const next = lines[i].match(/^(\s*)([-+*]|\d+[.)])\s+/);
          if (!next || next[1] !== list[1] || /^\d/.test(next[2]) !== ordered) break;
          const li = document.createElement('li');
          inline(li, lines[i].slice(next[0].length)); group.append(li); i++;
        }
        i--; el.append(group); continue;
      }
      const block = document.createElement(heading ? 'h' + heading[1].length : quote ? 'blockquote' : 'div');
      inline(block, line.slice((heading || quote)?.[0].length || 0));
      if (!line) { block.className = 'paragraph-break'; block.append(document.createElement('br')); }
      el.append(block);
    }
  }
}
  return { render, copyButton, copyPlainText };
}
