'use strict';
const linuxHost = globalThis.document?.documentElement?.dataset?.host === 'linux';
function resolveUILocale(raw) {
  const tag = String(raw || 'en').replaceAll('_', '-').toLowerCase();
  const language = tag.split('-')[0];
  if (language === 'zh' && tag.split('-').includes('hans')) return 'zh-Hans';
  if (language === 'zh') return tag.split('-').includes('hant') || tag.split('-').some(x => ['tw', 'hk', 'mo'].includes(x)) ? 'zh-Hant' : 'zh-Hans';
  return ['en', 'es', 'pt', 'ja', 'ko'].includes(language) ? language : 'en';
}
let uiLocale = typeof navigator === 'object' ? resolveUILocale(navigator.languages?.[0] || navigator.language) : 'zh-Hans';
let localeMessages = {}, languageOverride = '';
try {
  const saved = localStorage.getItem('pupu.uiLanguage');
  if (['zh-Hans','zh-Hant','en','ja','ko','pt','es'].includes(saved)) languageOverride = saved;
} catch {}
function tr(source, args = []) {
  const template = uiLocale === 'zh-Hans' ? source : localeMessages[source]?.[uiLocale] || localeMessages[source]?.en || source;
  const label = linuxHost && source.includes('Mac') ? template.replaceAll('Mac', 'Linux') : template;
  return label.replace(/\{(\d+)\}/g, (whole, index) => index < args.length ? String(args[index] ?? '') : whole);
}
async function loadLanguage() {
  const response = await fetch('/localization.json', { credentials: 'same-origin' });
  if (!response.ok) throw Error('Could not load language resources. Please reload.');
  localeMessages = await response.json();
  applyLanguage();
}
function applyLanguage() {
  uiLocale = languageOverride || resolveUILocale(navigator.languages?.[0] || navigator.language);
  document.documentElement.lang = uiLocale;
  document.querySelectorAll('[data-l10n]').forEach(el => { el.textContent = tr((linuxHost && el.dataset.linuxL10n) || el.dataset.l10n); });
  document.querySelectorAll('[data-l10n-placeholder]').forEach(el => { el.placeholder = tr(el.dataset.l10nPlaceholder); });
  document.querySelectorAll('[data-l10n-label]').forEach(el => { el.setAttribute('aria-label', tr(el.dataset.l10nLabel)); });
  document.title = tr('Pupu · 随身陪伴');
  if (typeof $ === 'function') {
    $('closeFolders').textContent = tr(foldersFromAbilities ? '返回能力中心' : '返回对话');
    $('closePermissions').textContent = tr(permissionsFromAbilities ? '返回能力中心' : '返回对话');
  }
}

const $ = id => document.getElementById(id);
// Only unacknowledged sends survive a reload. Never reuse an id by comparing text or file sizes.
const pending = new Map();
try {
  const saved = JSON.parse(sessionStorage.getItem('pupu-pending-send'));
  for (const request of Array.isArray(saved) ? saved : [saved]) {
    if (request?.sessionId && request.requestId) pending.set(request.requestId, request);
  }
} catch {}
function persistPending() {
  try {
    if (pending.size) sessionStorage.setItem('pupu-pending-send', JSON.stringify([...pending.values()]));
    else sessionStorage.removeItem('pupu-pending-send');
  } catch { /* A photo may exceed storage quota. The live job still retains its bytes. */ }
}
let earlierBefore = null;
let sharedSpaceAttention = 0;
function paintSharedSpaceAttention() {
  if (!linuxHost) return;
  const unread = sharedSpaceAttention > 0;
  for (const id of ['boardOpen', 'sideSettings', 'mobileSettings']) {
    const button = $(id);
    if (button) button.classList.toggle('shared-unread', unread);
  }
}
let permissionsFromAbilities = false, foldersFromAbilities = false;
let csrf = '', cursor = 0, runId = null, ownRunId = null, activeRunSession = null, current = null, streaming = null, refreshNeeded = false, polling = false, lastAutoRefresh = 0, sessionRevision = null, viewGeneration = 0, lastScheduled = [];
let offline = false;
function error(message) {
  showToast(message, tr('关闭'));
}
const errors = {
  SPACE_CONFLICT:tr('另一台设备已修改此空间，请刷新后重试。'),
  SPACE_TASK_DENIED:tr('该任务未在空间中声明或暂时无法运行。'),
  SPACE_QUOTA:tr('空间数据超出限制。'),
  SPACE_UNAVAILABLE:tr('空间暂时无法预览'),
  DUPLICATE:tr('这个目录已经在空间里了'),
  NO_ENTRY:tr('目录里没有 index.html'),
  SEARCH_QUERY_TOO_SHORT:tr('至少输入 3 个字符。'),
  WORKSPACE_BUSY:tr('Pupu 正在做任务，完成后再调整开关。'),
  WORKSPACE_INVALID:tr('命令工作目录未授权或不可用。'),
  EXT_CHANGED:tr('另一端修改了能力，请刷新后再试。'),
  EXT_EXISTS:tr('扩展已安装。'),
  SKILL_REPO_NOT_FOUND:tr('仓库不存在或无法公开访问。'),
  SKILL_NOT_FOUND:tr('仓库中找不到对应的 Skill。'),
  EXT_CONNECT:tr('连接失败，稍后再试。'),
  EXT_INVALID:tr('请检查扩展名称和来源。'),
  EXT_FAILED:tr('请检查扩展名称和来源。'),
  SEARCH_UNREACHABLE:tr('连接失败，稍后再试。'),
  CHANNEL_FAILED:'连接失败，稍后再试。', CHANNEL_BUSY:'正在忙',
  CHANNEL_QR_EXPIRED:'二维码已失效，请刷新后重试。',
  MODEL_CHECK_FAILED:'验证失败，请检查地址、模型和密钥。',
  PUPU_BASE_URL_INVALID:'请填写有效的 HTTPS 服务地址。',
  PUPU_API_KEY_REQUIRED:'API 密钥', PUPU_MODEL_REQUIRED:'模型',
  MODEL_BUSY:'正在忙',
  MODEL_CHANGED:tr('模型列表已更新，请重新打开设置。'),
  MODEL_CURRENT:tr('请先切换到其他模型。'),
  MODEL_LIMIT:tr('最多保存 20 个模型。'),
  SESSION_ACTIVE: tr('请先在 Mac 上切换到其他会话'),
  SESSION_BUSY: tr('请等待当前任务完成再修改会话'),
  SESSION_NOT_FOUND: tr('来源对话已删除或不可用'),
  PROJECT_ROOT_INVALID: tr('文件夹授权已取消或路径变化。'),
  INVALID_CHANNEL: tr('暂时读不到可用的提醒渠道。'),
  TASK_CHANGED: tr('确认已过期，请刷新任务列表。'),
  MEMORY_CHANGED: tr('这条记忆已更新，请刷新后再修改。'),
  MEMORY_UNAVAILABLE: tr("记忆暂时没读到，请重试。"),
  STEER_REJECTED: tr("引导没成功（{0}），这条还在排队", ['Pupu']), ABILITY_BUSY: tr("Pupu 正在做任务，完成后再调整开关。"), ABILITY_STATE_CHANGED: tr("另一端修改了能力，请刷新后再试。"), ABILITY_CONFIRM_REQUIRED: tr("请确认关闭影响后重试。"), PAIR_CODE_INVALID: tr("配对码已过期或不正确，请在 Mac 生成新码。"), PAIR_RATE_LIMIT: tr("尝试次数过多，请 10 分钟后再试。"), PUPU_BUSY_OR_UNAVAILABLE: tr("Pupu 正在忙，或 Mac 尚未连接模型。稍等后再发送，文字还在输入框里。"),
  PUPU_BUSY_TURN: tr("这一轮还没结束。按回车排队，或等它收尾再插话。"),
  PUPU_BUSY_ATTACHMENT: tr("带图的消息不能插话，只能排队或等这一轮结束。"),
  PUPU_UNAVAILABLE: tr("Pupu 现在接不了新消息：模型未就绪，或上一轮还在收尾。"), APPROVAL_EXPIRED: tr("这次确认已结束，没有继续执行。"), REQUEST_FAILED: tr("请求未完成，请先刷新核对结果，勿重复执行。"), ATTACHMENT_INVALID: tr("读不了这个文件"), ATTACHMENT_TOO_LARGE: tr("一次最多 5 个文件，单个 10 MB，合计 20 MB。") };
let localTicket;
async function api(path, body, timeout) {
  if (localTicket) {
    if (path !== 'query' && !(path === 'linux/spaces' && body.action === 'save')) throw Error('SPACE_UNAVAILABLE');
    body = {...body, ticket:localTicket, method:body.method || 'save'};
    path = 'local-space';
  }
  const limit = AbortSignal.timeout(timeout ?? 20000);
  const response = await fetch(`/api/${path}`, { credentials: 'same-origin', signal: limit, ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pupu-CSRF': csrf }, body: JSON.stringify({ ...body, locale: uiLocale }) }) });
  const value = await response.json();
  if (!response.ok) { if (response.status === 401) { clearSpaces(); endDictation(true); $('pairHeader').hidden = false; document.querySelectorAll?.('dialog[open]').forEach(d => d.close()); $('pair').hidden = false; $('chat').hidden = true; if ($('sidebar')) $('sidebar').hidden = true; $('abilitiesButton').hidden = $('foldersButton').hidden = $('permissionsButton').hidden = true; permissionsFromAbilities = foldersFromAbilities = false; $('permissions').close(); $('permissionList').replaceChildren(); $('abilities').close(); $('abilityList').replaceChildren(); } throw Object.assign(Error(`${tr(errors[value.error] || (/^EXT_HTTP_\d+$/.test(value.error) ? tr('连接失败') + ' · HTTP ' + value.error.slice(9) : value.error) || '暂时没连上 Mac。')}${value.error && errors[value.error] ? ` (${value.error})` : ''}`),{code:value.error}); }
  return value;
}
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
function bubble(role, text, message, sessionId, pane = $('messages')) {
  const el = node('div', 'bubble ' + role);
  const stick = pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 16;
  const head = node('div', 'who', role === 'assistant' ? 'Pupu' : tr('你'));
  if (role === 'user' && message?.mode) head.append(node('span', 'mode-tag', '#' + tr(message.mode === 'think' ? '三思' : '计划')));
  if (text || !message) head.append(copyButton(() => el.dataset.raw, 'message-copy', tr('复制')));
  el.append(head);
  if (role === 'assistant' && message?.reasoning && reasoningAllowed) {
    const details = node('details', 'reasoning');
    details.append(node('summary', '', tr('思考过程')), node('div', '', message.reasoning));
    el.append(details);
  }
  el.messageBody = node('div', 'message-body');
  el.append(el.messageBody);
  if (role === 'assistant') render(el, text || '');
  else {
    el.dataset.raw = text || '';
    // The shared history includes extracted documents verbatim. Keep that text accessible
    // without filling the transcript with an entire workbook after a refresh.
    const parts = (text || '').split(/(?:^|\n\n)--- ([^\n]{1,120}\.[a-z0-9]{1,10}(?:（(?:PDF|Word|Excel) 提取的文字）)?) ---\n/i);
    if (parts[0]) el.messageBody.append(node('span', 'bubble-text', parts[0]));
    for (let index = 1; index < parts.length; index += 2) {
      const file = node('details', 'history-file');
      file.append(node('summary', '', parts[index]), node('div', '', parts[index + 1]));
      el.messageBody.append(file);
    }
  }
  for (const image of message?.images || []) el.append(picture(sessionId, message, image));
  if (message?.react?.emoji) el.append(node('span', 'reaction', String(message.react.emoji)));
  if (message?.choice?.options?.length) el.append(choices(message, pane !== $('messages')));
  pane.append(el);
  if (stick) pane.scrollTop = pane.scrollHeight;
  return el;
}

// Choice cards: same as the Mac — send the option's own text, not a phone-only protocol.
function choices(message, readOnly = false) {
  const box = document.createElement('div'); box.className = 'choices'; box.dataset.messageId = message.id || '';
  for (const option of message.choice.options) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'choice';
    const label = document.createElement('span'); label.textContent = String(option.label ?? ''); button.append(label);
    if (option.hint) { const hint = document.createElement('small'); hint.textContent = String(option.hint); button.append(hint); }
    if (readOnly) button.disabled = true;
    else button.onclick = () => pick(button, String(option.label ?? ''));
    box.append(button);
  }
  return box;
}
// A later user message settles all older cards, including after paging or reconnecting.
function settleChoices() {
  let latest = null;
  for (const row of $('messages').children) {
    if (row.className === 'bubble user') latest = null;
    const card = row.querySelector('.choices');
    if (card) latest = card;
  }
  for (const card of $('messages').querySelectorAll('.choices')) {
    const disabled = card !== latest || !!runId || sending || creating || !available || queued.length > 0;
    for (const button of card.querySelectorAll('button')) button.disabled = disabled;
  }
}
function pick(button, label) {
  settleChoices();
  if (!label || button.disabled || !current) return;
  // The option is its own turn. Never borrow the composer's mode, photos or quoted text.
  queued.push({ sessionId: current, text: label, pictures: [], quotes: [], mode: null });
  settleChoices();
  paintQueued();
  return flushQueued();
}
// A just-sent image shows locally (object URL). Images stay out of the message list:
// fetched by session + message + index in the browser, so one missing image does not
// break the message; click to enlarge.
function picture(sessionId, message, image) {
  const frame = document.createElement('button'); frame.type = 'button'; frame.className = 'message-image';
  const img = document.createElement('img'); img.loading = 'lazy'; img.decoding = 'async'; img.alt = tr('图片');
  // Show the just-sent image locally first; don't wait for the Mac round trip.
  const source = image.url || `api/image?sessionId=${encodeURIComponent(sessionId)}&messageId=${encodeURIComponent(message.id)}&index=${image.index}`;
  const load = source => { img.onerror = () => fail(); img.onload = () => { frame.classList.remove('broken'); frame.append(img); }; img.src = source; };
  // A miss must not be permanent: click retries (query param bypasses the failed cache).
  const fail = () => {
    frame.classList.add('broken'); frame.disabled = false; frame.textContent = tr("这张图没读到，动手点一下重试。");
    frame.onclick = () => { frame.replaceChildren(); frame.classList.remove('broken'); frame.onclick = null; load(`${source}${source.includes('?') ? '&' : '?'}retry=${Date.now()}`); };
  };
  img.onclick = () => viewer(img.src);
  load(source);
  return frame;
}
function viewer(src) {
  const layer = document.createElement('div'); layer.className = 'viewer';
  const img = document.createElement('img'); img.src = src; img.alt = tr('图片');
  layer.append(img); $('viewer')?.remove(); layer.id = 'viewer';
  layer.onclick = () => layer.remove(); ($('spacesDialog').open ? $('spacesDialog') : $('previewDialog').open ? $('previewDialog') : document.body).append(layer);
}
async function history(older = false, force = false, follow = false) {
  if (!current || (runId && !force && !browsing())) return;
  const selected = current;
  // Every read supersedes the previous one, and so does anything that takes over the pane (a
  // send, a switch). A response that comes back after that is stale: rendering it would wipe the
  // message the phone just sent. Dropped renders only; nothing is re-sent or undone here.
  const generation = ++viewGeneration;
  const data = await api('query', { method: 'open_session', sessionId: selected, ...(older ? { before: earlierBefore } : {}) });
  if (generation !== viewGeneration || selected !== current || (runId && !force && !browsing()) || streaming || sending) return;
  // An automatic refresh is only useful if the reader is still at the bottom. If they scrolled up
  // while the answer was in flight, the read is dropped whole: no DOM change, no baseline move, so
  // the next poll still sees the change and syncs again once they come back down. Manual refreshes
  // and paging are not gated by this.
  if (follow && !atBottom()) return;
  // Only a tail read moves the "already seen" baseline. Paging backwards returns the newest
  // revision too, and adopting it would mark a tail message that arrived meanwhile as seen.
  if (!older) sessionRevision = data.revision ?? null;
  const pane = $('messages'), previousHeight = pane.scrollHeight, previousTop = pane.scrollTop;
  pane.querySelector('.load-earlier')?.remove();
  const previous = older ? [...pane.childNodes] : [];
  pane.replaceChildren(); earlierBefore = data.nextBefore ?? null;
  if (earlierBefore !== null) {
    const button = document.createElement('button'); button.className = 'load-earlier'; button.textContent = tr("加载更早的消息");
    button.onclick = async () => { button.disabled = true; try { await history(true); } catch(e) { error(e.message); button.disabled = false; } }; pane.append(button);
  }
  for (const m of data.messages) bubble(m.role, m.text, m, selected);
  pane.append(...previous);
  pane.scrollTop = older ? previousTop + pane.scrollHeight - previousHeight : pane.scrollHeight;
  paintQueued();
  settleChoices();
  if (!older) void markVisible();
}
let sessionItems = [];
// Sidebar rows match the client: a kind icon on the left, title plus a small line on the right.
// Same rules as the client sessionSymbol: a project its icon, a task a clock, a channel its
// mark, the rest a chat bubble.
const PROJECT_ICONS = ['code', 'gamepad', 'doc', 'chart', 'brush', 'cube', 'terminal', 'globe', 'monitor', 'spark', 'chat', 'folder'];
function sessionIcon(item) {
  const icon = item?.project?.icon;
  const name = item?.kind === 'space' && !PROJECT_ICONS.includes(icon) ? 'i-grid'
    : item?.kind === 'task' ? 'i-clock'
    : ['project','space'].includes(item?.kind) ? `i-${PROJECT_ICONS.includes(icon) ? icon : 'folder'}`
    : 'i-chat';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `/icons.svg#${name}`);
  svg.append(use);
  return svg;
}
function sessionSub(item) {
  const draft = drafts.get(item.id);
  return [item.pinned && tr('置顶'), item.isDefault && tr('默认会话'),
    item.kind === 'project' && (item.project?.brief || tr('项目')), item.source?.label || item.source?.channelId,
    (draft?.text || draft?.pictures.length || draft?.quotes.length || draft?.mode || draft?.queued.length) && tr('草稿')
  ].filter(Boolean).join(' · ');
}
let searchTimer, searchVersion = 0, hits = [], searchNote = '';
function searchSessions(preserve = false) {
  const query = $('sessionSearch').value.trim();
  const version = ++searchVersion;
  clearTimeout(searchTimer);
  if (!preserve) hits = [];
  searchNote = query ? tr('正在搜索…') : '';
  renderSessionList();
  if (!preserve) $('sessionList').scrollTop = 0;
  if (!query) return;
  searchTimer = setTimeout(async () => {
    try {
      const result = await api('query', { method: 'search_sessions', query });
      if (version !== searchVersion) return;
      hits = result.hits || [];
      searchNote = result.partial || result.truncated ? tr('仅显示部分结果') : '';
    } catch {
      if (version !== searchVersion) return;
      searchNote = tr('暂时无法读取会话');
    }
    renderSessionList();
  }, 220);
}
function node(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
}
function renderSessionList() {
  const box = $('sessionList'), top = box.scrollTop;
  const query = $('sessionSearch').value.trim().toLowerCase();
  const selected = sessionItems.find(s => s.id === current);
  const unread = sessionItems.filter(s => s.unread).length;
  $('sideUnread').hidden = !unread;
  $('sideUnread').textContent = tr('未读') + ' ' + unread;
  $('sessions').replaceChildren(node('span', 'title', selected?.title || tr('会话')));
  if (unread) $('sessions').append(node('span', 'badge', String(unread)));
  $('sessions').append(node('span', 'arrow', '⌄'));
  box.replaceChildren();
  function row(item, hit) {
    const line = node('div', 'session-row');
    const button = node('button', 'session-link');
    button.type = 'button';
    button.append(sessionIcon(item));
    const body = node('span', 'body');
    body.append(node('span', 'title', item.title));
    const sub = hit?.snippet || sessionSub(item);
    if (sub) body.append(node('span', hit ? 'snippet' : 'sub', sub));
    button.append(body);
    if (item.unread) button.append(node('span', 'unread', tr('未读')));
    button.classList.toggle('on', item.id === current && !hit);
    button.onclick = () => {
      if ($('sessionPicker').open) $('sessionPicker').close();
      returnToChat();
      // Search hits preview to locate the match; otherwise switch straight in.
      // Switching is allowed during a run (like the Mac) — read-only there.
      if (hit) return preview(item, hit?.messageId);
      return selectSession(item.id);
    };
    line.append(button);
    if (!hit) {
      const more = node('button', 'session-more', '•••');
      more.setAttribute('aria-label', tr('设置') + ' · ' + item.title);
      more.onclick = () => editSession(item);
      line.append(more);
    }
    box.append(line);
  }
  for (const item of sessionItems) if (!query || item.title.toLowerCase().includes(query)) row(item);
  for (const hit of hits) {
    const item = sessionItems.find(s => s.id === hit.sessionId);
    if (item) row(item, hit);
  }
  if (searchNote || !box.children.length) box.append(node('p', 'empty',
    searchNote || (query ? tr('没有匹配的会话') : tr('聊起来后，会话会保存在这里。'))));
  box.scrollTop = top;
}

let previewVersion = 0;
async function preview(item, anchor) {
  const dialog = $('previewDialog'), pane = $('previewMessages');
  const version = ++previewVersion;
  dialog.onclose = () => { ++previewVersion; pane.replaceChildren(); dialog.querySelector('#viewer')?.remove(); };
  $('previewTitle').textContent = item.title;
  $('previewOpen').onclick = () => {
    if (!canSwitch()) return;
    dialog.close();
    void selectSession(item.id);
  };
  $('previewOpen').hidden = sending || creating || current === item.id;
  pane.replaceChildren();
  dialog.showModal();
  async function load(before) {
    try {
      const page = await api('query', { method: 'open_session', sessionId: item.id, before, anchor: before == null ? anchor : undefined });
      if (!dialog.open || version !== previewVersion) return;
      const height = pane.scrollHeight;
      pane.querySelector('.load-earlier')?.remove();
      const previous = [...pane.childNodes];
      pane.replaceChildren();
      if (page.nextBefore != null) {
        const older = node('button', 'load-earlier', tr('加载更早的消息'));
        older.onclick = () => { older.disabled = true; void load(page.nextBefore); };
        pane.append(older);
      }
      let match;
      for (const m of page.messages) {
        const el = bubble(m.role, m.text, m, item.id, pane);
        if (anchor && m.id === anchor) match = el;
      }
      pane.append(...previous);
      if (match) { match.classList.add('match'); match.scrollIntoView({ block: 'center' }); }
      else pane.scrollTop = before == null ? pane.scrollHeight : pane.scrollHeight - height;
    } catch (e) {
      if (version === previewVersion) pane.prepend(node('p', 'empty', e.message));
    }
  }
  await load();
}

let roots = [], undoTimer;
function editSession(item) {
  const dialog = $('sessionEditor');
  $('editTitle').value = item.title;
  $('pinSession').textContent = item.pinned ? tr('取消置顶') : tr('置顶');
  $('projectFields').hidden = $('deleteSession').hidden = !!item.isDefault;
  $('saveProject').textContent = item.project ? tr('修改项目') : tr('把这个会话设为项目');
  $('clearProject').hidden = !item.project;
  $('projectFields').open = false;
  $('projectBrief').value = item.project?.brief || '';
  $('projectRoot').replaceChildren();
  for (const path of new Set(['', ...roots, item.project?.root || ''])) {
    const option = node('option', '', path || tr('未绑定目录'));
    option.value = path;
    $('projectRoot').append(option);
  }
  $('projectRoot').value = item.project?.root || '';
  let icon = item.project?.icon || '';
  function icons() {
    $('projectIcons').replaceChildren();
    for (const name of PROJECT_ICONS) {
      const button = node('button', 'icon-option');
      button.setAttribute('aria-label', name);
      button.setAttribute('aria-pressed', String(name === (icon || 'folder')));
      button.append(sessionIcon({ kind: 'project', project: { icon: name } }));
      button.onclick = () => { icon = name; icons(); };
      $('projectIcons').append(button);
    }
  }
  icons();
  $('editError').textContent = '';
  $('confirmDelete').hidden = true;
  $('deleteSession').onclick = () => { $('confirmDelete').hidden = false; $('deleteSession').hidden = true; };
  async function apply(action, fields = {}) {
    $('editControls').disabled = true;
    try {
      await api('query', { method: 'edit_session', sessionId: item.id, action, ...fields });
      dialog.close();
      if (action === 'delete') {
        if ($('sessionPicker').open) $('sessionPicker').close();
        offerUndo(item);
      }
      await sessions(null, true).catch(e => error(e.message));
    } catch (e) { $('editError').textContent = e.message; }
    finally { $('editControls').disabled = false; }
  }
  $('renameSession').onclick = () => {
    if ($('editTitle').reportValidity() && $('editTitle').value.trim()) void apply('rename', { title: $('editTitle').value });
  };
  $('pinSession').onclick = () => apply('pin', { pinned: !item.pinned });
  $('saveProject').onclick = () => apply('project', { icon, root: $('projectRoot').value, brief: $('projectBrief').value });
  $('clearProject').onclick = () => apply('clear_project');
  $('confirmDelete').onclick = () => apply('delete');
  dialog.showModal();
}
function offerUndo(item) {
  const undo = $('undoDelete');
  clearTimeout(undoTimer);
  undo.hidden = false;
  undo.textContent = tr('撤销') + ' · ' + item.title;
  undo.onclick = async () => {
    undo.disabled = true;
    try {
      await api('query', { method: 'edit_session', action: 'restore', sessionId: item.id });
      undo.hidden = true;
      await sessions(null, true);
    } catch (e) { error(e.message); }
    finally { undo.disabled = false; }
  };
  undoTimer = setTimeout(() => { undo.hidden = true; }, 15000);
}
let lastPlan = null;
function renderPlan(plan) {
  if (plan && JSON.stringify(plan.items) === JSON.stringify(lastPlan?.items)) return;
  lastPlan = plan;
  const strip = $('planStrip');
  if (!strip) return;
  const items = Array.isArray(plan?.items) ? plan.items : [];
  const open = items.filter(item => item && item.step);
  if (!open.length) {
    if ($('planDialog')?.open) $('planDialog').close();
    strip.hidden = true; strip.textContent = ''; return;
  }
  if ($('planDialog')?.open) openPlan();
  const done = open.filter(item => item.status === 'completed').length;
  strip.hidden = false;
  const running = open.find(item => item.status === 'in_progress');
  strip.textContent = done === open.length
    ? tr('清单 {0}/{1} · 全部完成', [done, open.length])
    : running
    ? tr('清单 {0}/{1} · {2}', [done, open.length, running.step])
    : tr('清单 {0}/{1}', [done, open.length]);
}
function openPlan() {
  const dialog = $('planDialog'), list = $('planList');
  if (!dialog || !list || !lastPlan) return;
  if (!dialog.open) dialog.showModal();
  list.replaceChildren();
  for (const step of lastPlan.items || []) {
    const p = document.createElement('p');
    const mark = step.status === 'completed' ? '✓ ' : step.status === 'in_progress' ? '› ' : step.status === 'blocked' ? '! ' : '· ';
    p.textContent = mark + step.step;
    if (step.status === 'blocked') p.style.color = 'var(--error)';
    list.append(p);
  }
}
const drafts = new Map();
let creating = false, sending = false, available = false, listVersion = 0;
function switchTo(id) {
  if (id === current) return;
  endDictation(true);
  $('attachmentStatus').hidden = true;
  pendingAttachments = null;
  if (current) {
    const draft = snapshot();
    if (draft.text || draft.pictures.length || draft.quotes.length || draft.mode || queued.length) {
      drafts.set(current, { ...draft, queued });
    }
  }
  ++viewGeneration;
  current = id;
  sessionRevision = null;
  earlierBefore = null;
  streaming = null;
  $('messages').replaceChildren();
  renderPlan(null);
  const draft = drafts.get(id);
  drafts.delete(id);
  queued = draft?.queued || [];
  restore(draft);
  paintQueued();
}
// A run is going and you are viewing another chat: read-only (same as the Mac).
function browsing() {
  return !!runId && !!activeRunSession && current !== activeRunSession;
}
function canSwitch() {
  // Switching during a run is allowed (just cannot send there) — same as the Mac.
  if (!sending && !creating) return true;
  error(tr('先等待当前任务完成，再切换对话。'));
  return false;
}
async function selectSession(id) {
  if (!id || id === current || !canSwitch()) return;
  ++listVersion;
  switchTo(id);
  renderSessionList();
  paintSend();
  // Back to the working session during a run: messages were cleared, so force-reload.
  await history(false, !!runId).catch(e => error(e.message));
}
let lastList = 0, lastCatalog, reading = false;
async function sessions(preferred, background = false) {
  const version = ++listVersion;
  const list = await api('query', { method: 'list_sessions' });
  if (version !== listVersion) return;
  lastList = Date.now();
  if (list.suggestions?.length) {
    for (const chip of modeButtons()) {
      const key = chip.querySelector('[data-l10n]')?.dataset.l10n;
      if (key) chip.hidden = !list.suggestions.includes(key);
    }
  }
  const rank = item => item.pinned ? 0 : item.isDefault ? 1 : item.kind === 'project' ? 2 : 3;
  const next = (list.items || []).filter(s => s.kind !== 'task').sort((a, b) => rank(a) - rank(b));
  const changed = JSON.stringify(next) !== JSON.stringify(sessionItems);
  sessionItems = next;
  const previous = current;
  if (!current || (!preferred && !next.some(s => s.id === current) && !sending && !runId && !creating)) {
    const fallback = next.find(s => previous ? s.isDefault : s.id === (preferred || list.activeId));
    switchTo(fallback?.id || next[0]?.id || null);
  }
  if (changed || !background || current !== previous) {
    if (changed && $('sessionSearch').value.trim()) searchSessions(true);
    else renderSessionList();
  }
  if (!background || previous !== current) await history();
  else void markVisible();
}
function atBottom() {
  const pane = $('messages');
  return pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 16;
}
async function markVisible() {
  const item = sessionItems.find(s => s.id === current);
  const revision = sessionRevision;
  if (!item?.unread || !revision || reading || runId || sending || streaming || $('chat').hidden ||
      document.visibilityState === 'hidden' || document.querySelector?.('dialog[open], #viewer') ||
      !atBottom()) return;
  reading = true;
  try {
    const result = await api('query', { method: 'edit_session', action: 'read', sessionId: item.id, revision });
    if (result.ok && sessionItems.includes(item)) {
      item.unread = 0;
      renderSessionList();
    }
  } catch { /* Retry on the next visible poll. */ }
  finally { reading = false; }
}
$('messages').addEventListener('scroll', markVisible);
let automaticPolling = false, pollTimer, pollAgain = false, interactive = false;

function pollDelay(hidden, active) {
  return active ? 1200 : hidden ? 15000 : 4000;
}

function schedulePoll(immediate = false) {
  if (!automaticPolling) return;
  clearTimeout(pollTimer);
  if (polling) {
    pollAgain ||= immediate;
    return;
  }
  const active = interactive || sending || runId || streaming || refreshNeeded;
  pollTimer = setTimeout(poll, immediate ? 0 : pollDelay(document.visibilityState === 'hidden', active));
}

document.addEventListener?.('visibilitychange', () => {
  lastList = 0;
  schedulePoll(document.visibilityState !== 'hidden');
});
function approvals(items) {
  const focus = document.activeElement;
  if (focus?.closest('#approvals') && $('approvals').dataset.ids === items.map(i => i.id).join()) return;
  if ($('approvals').dataset.ids === items.map(i => i.id).join()) return;
  $('approvals').dataset.ids = items.map(i => i.id).join(); $('approvals').replaceChildren();
  for (const item of items) {
    const card = document.createElement('article'); card.className = 'approval';
    const title = document.createElement('strong'); title.textContent = tr(item.title);
    const detail = document.createElement('pre'); detail.textContent = item.detail;
    card.append(title, detail);
    if (item.folder) { const scope = document.createElement('p'); scope.className = 'scope'; scope.textContent = tr("授权范围：{0}", [item.folder]); card.append(scope); }
    if (item.trustScope) { const scope = document.createElement('p'); scope.className = 'scope'; scope.textContent = item.trustScope; card.append(scope); }
    let choice;
    if (item.windows.length) { choice = document.createElement('select'); choice.setAttribute('aria-label', tr("目标窗口")); for (const w of item.windows) { const o = document.createElement('option'); o.value = w.windowId; o.textContent = `${w.title || tr("未提供标题的窗口")} · #${w.windowId}${w.description ? ' · ' + w.description : ''}`; choice.append(o); } card.append(choice); }
    const actions = [[tr("取消"), false], [tr("确认这次操作"), true]];
    // Only offer the immutable scope supplied by the Mac (app or folder group).
    // The phone selects consent; it cannot edit or expand that scope.
    if (item.canTrust) actions.push([item.trustLabel || tr("始终允许此文件夹"), true, true]);
    for (const [label, approved, trust] of actions) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = async () => { for (const btn of card.querySelectorAll('button')) btn.disabled = true; try { await api('approval', { id: item.id, approved, trust: trust === true, windowId: choice ? Number(choice.value) : undefined }); card.remove(); } catch(e) { error(e.message); } };
      card.append(b);
    }
    $('approvals').append(card);
  }
}
let scheduledRevision = null;
function scheduledTasks(items = []) {
  // Polling must not replace the user's open window selection every second.
  const revision = JSON.stringify(items.map(task => ({ ...task, expired: !!task.approval && task.approval.expiresAt <= Date.now() })));
  if (revision === scheduledRevision) return;
  scheduledRevision = revision;
  const root = $('scheduledTasks'); root.replaceChildren();
  for (const task of items) {
    const card = document.createElement('article'); card.className = 'approval';
    const title = document.createElement('strong'); title.textContent = `${task.title || ''} · ${tr(task.status === 'waiting_environment' ? "等待环境恢复" : task.status === 'waiting_approval' ? "等待授权" : task.status === 'needs_verification' ? "需要核对结果" : "任务额度已用完")}`; card.append(title);
    const button = (label, action, disabled = false) => {
      const b = document.createElement('button'); b.textContent = label; b.disabled = disabled;
      b.onclick = async () => { b.disabled = true; try { await action(); card.remove(); } catch (e) { error(e.message); b.disabled = false; } }; card.append(b); return b;
    };
    button(tr("停止任务"), () => api('task', { action: 'cancel', taskId: task.id }));
    if (task.status === 'waiting_approval' && task.approval?.expiresAt <= Date.now()) {
      button(tr("重新获取确认"), () => api('task', { action: 'refresh', taskId: task.id }));
    } else if (task.status === 'waiting_environment') {
      button(tr("环境恢复后继续"), () => api('task', { action: 'retry_environment', taskId: task.id }));
    } else if (task.status === 'waiting_approval' && !task.boundHere) {
      button(tr("在这台手机确认任务"), () => api('task', { action: 'bind', taskId: task.id }));
    } else if (task.approval) {
      const p = task.approval;
      const detail = document.createElement('pre'); detail.textContent = p.detail; card.append(detail);
      let choice;
      const actions = [];
      if (p.windows.length) {
        choice = document.createElement('select');
        if (p.windows.length > 1) { const empty = document.createElement('option'); empty.value = ''; empty.textContent = tr("目标窗口"); choice.append(empty); }
        for (const w of p.windows) { const o = document.createElement('option'); o.value = String(w.windowId); o.textContent = `${w.title || tr("未提供标题的窗口")} · #${w.windowId} ${w.description || ''}`; choice.append(o); }
        choice.onchange = () => actions.forEach(b => b.disabled = !choice.value);
        card.append(choice);
      }
      const decide = (approved, trust = false) => api('task', { action: 'decide', decision: { taskId: task.id, approvalId: p.id, version: p.version, approved, trust, windowId: choice && choice.value ? Number(choice.value) : undefined } });
      actions.push(button(tr("确认这次操作"), () => decide(true), choice && !choice.value));
      if (p.canTrust) actions.push(button(tr("始终允许此操作（准确参数）"), () => decide(true, true), choice && !choice.value));
    }
    root.append(card);
  }
}
let reasoningAllowed = false;
function progressStatus(state) {
  const line = $('runStatus');
  const info = state.progress;
  const parts = [];
  if (state.approvals.length) parts.push(tr('等待你的确认'));
  if (info && info.runId === runId) {
    if (info.round && !info.replying) parts.push(tr('第 {0}/{1} 轮思考中 · {2} 秒', [info.round, info.total, info.seconds]));
    else parts.push(info.replying ? tr('正在回复') : tr('执行任务中'), info.seconds + ' s');
    if (info.helpers) parts.push(tr('分身 {0} 个 · {1}', [info.helpers, tr('工作中')]));
    parts.push(browsing() ? tr('浏览中 · 任务继续运行') : tr('可排队发送'));
  } else if (state.busySource) {
    parts.push(state.busySource === 'remote' ? tr('另一台设备正在使用 Pupu') : state.busySource === 'scheduler' ? tr('定时任务') : state.busySource === 'approval'
      ? tr('等待你的确认') : state.busySource === 'setup' ? tr(linuxHost ? '请用管理员配对码登录并配置模型。' : '请在 Mac 上检查模型设置') : tr('Mac 正在工作'), tr('可只读浏览'));
  }
  line.hidden = !parts.length;
  line.textContent = parts.join(' · ');
  const timings = Object.entries(info?.timings || {}).map(([n, sec]) => tr('第 {0} 轮用了 {1} 秒', [n, sec]));
  $('roundTimes').textContent = timings.join(' · ');
  $('roundTimes').hidden = !timings.length;
}
async function poll() {
  if (polling) return; polling = true;
  try {
    const beforeSend = deliveryVersion, viewed = current;
    const state = await api(`state?after=${cursor}${current ? `&session=${encodeURIComponent(current)}` : ''}`); csrf = state.csrf;
    if (spaceDevice !== state.deviceId) {
      if (spaceDevice) clearSpaces();
      spaceDevice = state.deviceId;
    }
    lastScheduled = state.scheduledTasks || []; scheduledTasks(lastScheduled);
    const hasSharedBoards = Number(state.sharedSpace?.boards) > 0;
    sharedSpaceAttention = hasSharedBoards ? (Number(state.sharedSpace?.total) || 0) : 0;
    paintSharedSpaceAttention();
    const wasPaired = $('chat').hidden; $('pair').hidden = true; $('chat').hidden = false; $('abilitiesButton').hidden = false;
    $('foldersButton').hidden = false;
    $('permissionsButton').hidden = linuxHost;
    if (linuxHost) {
      $('channelOpen').hidden = !state.linux?.admin || !state.linux.configured;
      $('addSpace').hidden = $('manageSpace').hidden = !state.linux?.admin;
      $('linuxHealthOpen').hidden = $('linuxManage').hidden = !state.linux?.admin;
      $('boardOpen').hidden = !hasSharedBoards;
      $('boardOpen').onclick = () => window.open('/boards','_blank','noopener');
      $('settingsMemory').hidden = $('settingsTasks').hidden = false;
      $('folderForm').hidden = !state.linux?.admin;
      if (!state.linux?.admin) {
        $('workspaceAccess').replaceChildren();
        $('workspaceAccess').hidden = true;
      }
      $('extensions').hidden = !state.linux?.admin;
      if (wasPaired && state.linux?.admin && !state.linux.configured) void openLinuxSettings();
    }
    $('pairHeader').hidden = true;
    if ((wasPaired || Date.now() - lastSpaceList > 60000) &&
        ($('spacesDialog').open || (wideWindow?.matches && !$('sideSpaceList').hidden))) void loadSpaceList();
    interactive = !!(state.active.length || state.approvals?.length ||
      state.scheduledTasks?.some(task => task.approval) || (state.busySource && state.busySource !== 'setup'));
    connectionStatus(state.active.length || (state.busySource && state.busySource !== 'setup') ? 'busy' : 'online');
    if ($('sidebar')) $('sidebar').hidden = false; offline = false;
    if (current && state.session?.id === current) {
      const plan = state.session.plan;
      renderPlan(plan && plan.sessionId === current ? plan : null);
    }
    // A poll started before admission must not release a newer send.
    if (beforeSend === deliveryVersion && !sending) {
      const previousRun = runId, wasAvailable = available, previousRunSession = activeRunSession;
      available = state.available;
      runId = state.active[0] || null;
      activeRunSession = state.activeSession || null;
      $('stop').hidden = !runId;
      paintSend();
      reconcile(state.receipts);
      if (previousRun !== runId || wasAvailable !== available || previousRunSession !== activeRunSession) paintQueued();
      if (!runId) {
        ownRunId = null;
        if (guidance.length) { guidance.length = 0; paintGuidance(); }
        if (available) void flushQueued();
      }
    }
    if (!reasoningAllowed && state.showReasoning && !wasPaired) refreshNeeded = true;
    if (reasoningAllowed && !state.showReasoning) {
      document.querySelectorAll?.('.reasoning').forEach(el => el.remove());
    }
    reasoningAllowed = state.showReasoning === true;
    progressStatus(state);
    approvals(state.approvals);
    roots = state.folders;
    if (!linuxHost || !state.linux?.admin) $('folderList').replaceChildren(...state.folders.map(path => { const p = document.createElement('p'); p.textContent = path; return p; }));
    const stick = atBottom();
    for (const event of state.events) {
      if (viewed !== current || (event.sessionId && event.sessionId !== current)) continue;
      if (event.attachments?.length) showAttachmentStatus(event.attachments, event.id);
      if (event.delta) { if (!streaming) streaming = bubble('assistant', ''); render(streaming, (streaming.dataset.raw || '') + event.delta); }
      if (event.assistantMessage) { if (streaming) render(streaming, event.assistantMessage); else bubble('assistant', event.assistantMessage); streaming = null; }
      if (event.ended) { if (event.error) error(tr("这次请求未完成，请刷新核对进度。")); streaming = null; refreshNeeded = true; }
    }
    if (stick && state.events.length) $('messages').scrollTop = $('messages').scrollHeight;
    if (pendingAttachments && beforeSend === deliveryVersion && !sending &&
        !state.active.includes(pendingAttachments.run)) {
      showAttachmentStatus(pendingAttachments.items.map(item =>
        item.status === 'prepared' ? { ...item, status: 'rejected' } : item));
    }
    cursor = state.cursor;
    // A turn started on the Mac (or by Codex) never reaches this page as a stream: the bridge only
    // forwards runs this phone started. The session revision is durable, so a reply that lands
    // entirely between two polls still shows up on the next one — a busy flag could not, because
    // both polls would read it as false. Never interrupts a reader who scrolled up, never re-sends
    // anything, and leaves the phone's own streaming reply alone.
    const changed = !!(state.session && current && state.session.id === current && state.session.revision && state.session.revision !== sessionRevision);
    if (wasPaired) {
      lastCatalog = state.catalogVersion;
      await sessions(state.activeSession);
      if (runId && current === state.activeSession) await history(false, true);
    }
    else if (changed && stick && !streaming && !(runId && runId === ownRunId) && Date.now() - lastAutoRefresh > 1000) { lastAutoRefresh = Date.now(); await history(false, true, true); }
    else if ((refreshNeeded || state.gap) && stick && !runId) { refreshNeeded = false; await history(); }
    if (!wasPaired && !creating && document.visibilityState !== 'hidden' &&
        (state.catalogVersion !== lastCatalog || Date.now() - lastList > 9000)) {
      await sessions(null, true);
      lastCatalog = state.catalogVersion;
    }
    void markVisible();
  } catch(e) {
    connectionStatus('offline');
    if (!offline && !$('chat').hidden) error(tr("暂时没连上 Mac。连接恢复后会同步进度，不会自动重发任务。"));
    offline = true;
  }
  finally {
    polling = false;
    schedulePoll(pollAgain);
    pollAgain = false;
    settleChoices();
  }
}
$('pairForm').onsubmit = async e => { e.preventDefault(); try { csrf = (await api('pair', { code: $('code').value.replace(/\s/g, ''), lifetime: $('lifetime').value })).csrf; $('code').value = ''; await poll(); } catch(e) { error(e.message); } };
$('sessions').onclick = () => {
  $('pickerBody').append($('searchBox'), $('sessionList'));
  $('searchBox').hidden = false;
  $('sessionPicker').showModal();
  void sessions(null, true).catch(e => error(e.message));
};
$('sessionPicker').addEventListener('close', () => {
  $('sessionHost').append($('searchBox'), $('sessionList'));
  $('searchBox').hidden = !$('sessionSearch').value;
});
for (const [id, dialog] of [['closePicker', 'sessionPicker'], ['closeEditor', 'sessionEditor'], ['closePreview', 'previewDialog']]) {
  $(id).onclick = () => $(dialog).close();
}
$('refresh').onclick = () => { $('settingsDialog').close(); void sessions().catch(e => error(e.message)); };
let staged = [];
const documentMimes = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
function fileType(file) {
  if (file.type.startsWith('image/')) return file.type;
  const suffix = file.name.split('.').pop().toLowerCase();
  if (Object.hasOwn(documentMimes, suffix)) return documentMimes[suffix];
  return /\.(txt|md|markdown|csv|tsv|jsonl?|xml|ya?ml|log|ini|toml|conf|srt|vtt|tex|py|m?js|tsx?|swift|dart|java|kt|c|h|cpp|cs|go|rs|rb|php|sh|sql|css|html?)$/i.test(file.name) ? 'text/plain' : '';
}
function renderStaged() {
  $('pictures').replaceChildren();
  $('pictures').hidden = !staged.length;
  staged.forEach((item, index) => {
    const chip = node('figure', 'staged');
    if (item.file?.type.startsWith('image/') || !item.file) {
      const img = document.createElement('img'); img.src = item.url; img.alt = item.file?.name || tr('图片');
      chip.append(img);
    } else {
      chip.className += ' document';
      chip.append(node('strong', '', item.file.name), node('small', '', Math.ceil(item.file.size / 1024) + ' KB'));
    }
    const drop = node('button', '', '✕');
    drop.type = 'button'; drop.setAttribute('aria-label', tr('移除') + ' ' + (item.file?.name || tr('图片')));
    drop.onclick = () => { if (item.url) URL.revokeObjectURL(item.url); staged.splice(index, 1); renderStaged(); };
    chip.append(drop); $('pictures').append(chip);
  });
}
function stage(files) {
  for (const file of files) {
    if (staged.length >= 5) { error(tr('一次最多 5 个文件')); break; }
    const mime = fileType(file);
    if (!mime || !file.size) { error(file.name + ' · ' + tr('读不了这个文件')); continue; }
    if (mime === 'text/plain' && file.size > 262144) { error(tr('文本文件不能超过 256 KB')); continue; }
    const image = mime.startsWith('image/');
    if (!image && file.size > 10485760) { error(tr('一次最多 5 个文件，单个 10 MB，合计 20 MB。')); continue; }
    staged.push({ file, url: image ? URL.createObjectURL(file) : null });
  }
  renderStaged();
}
async function encodeAttachment(file) {
  const mime = fileType(file);
  if (mime.startsWith('image/')) return shrink(file);
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error(tr('读不了这个文件')));
    reader.readAsDataURL(file);
  });
  return { name: file.name, mime, bytesBase64: data.slice(data.indexOf(',') + 1) };
}
let pendingAttachments = null;
function showAttachmentStatus(items, run) {
  pendingAttachments = items.some(item => item.status === 'prepared') ? { run, items } : null;
  const box = $('attachmentStatus');
  box.replaceChildren();
  for (const item of items) {
    const status = item.status === 'delivered' ? tr('已接收') : item.status === 'prepared' ? tr('等待中')
      : item.reason || tr('没有确认送达');
    box.append(node('span', item.status, item.name + ' · ' + status));
  }
  const close = node('button', '', '✕');
  close.setAttribute('aria-label', tr('关闭'));
  close.onclick = () => { box.hidden = true; pendingAttachments = null; };
  box.append(close); box.hidden = !items.length;
}
// Resize only, keep the format: screenshots stay lossless, photos compress anyway.
async function shrink(file) {
  let bitmap;
  // HEIC from the iPhone album may arrive raw and the browser can't decode it: say so plainly.
  try { bitmap = await createImageBitmap(file); } catch { throw Error(tr("这张图读不出来，换一张试试。")); }
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const data = canvas.toDataURL(mime, 0.85);
  return { name: file.name || '照片', mime, bytesBase64: data.slice(data.indexOf(',') + 1) };
}
$('pick').onclick = () => $('pictureInput').click();
// The composer grows with text up to ~6 lines: don't take half the phone screen.
const grow = () => { const el = $('message'); el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 140)}px`; };
// How this sentence is asked: one at a time, cleared on send. Same as #plan / #triple-think.
let turnMode = null;
const modeButtons = () => [...($('quickActions')?.querySelectorAll('.chip') || [])];
function paintModes() {
  for (const b of modeButtons()) b.classList.toggle('on', b.dataset.mode === turnMode);
  const box = $('modes');
  if (!box) return;
  box.replaceChildren();
  if (!turnMode) return;
  const token = document.createElement('button');
  token.type = 'button';
  token.className = 'mode-token';
  token.textContent = tr(turnMode === 'think' ? '三思' : '计划');
  token.setAttribute('aria-label', tr(turnMode === 'think' ? '取消三思' : '取消计划'));
  token.onclick = () => { turnMode = null; paintModes(); $('message').focus(); };
  box.append(token);
}
for (const b of modeButtons()) b.onclick = () => { turnMode = turnMode === b.dataset.mode ? null : b.dataset.mode; paintModes(); $('message').focus(); };

$('message').addEventListener('input', grow);
$('pictureInput').onchange = event => { stage([...event.target.files]); event.target.value = ''; };

// Enter while a run is active: queue and auto-send later; Cmd/Ctrl+Enter steers now.
let queued = [];
// Quote: selection saved from a message, sent as a > block first.
// Like the client: pointers only, capped, no duplicates.
const quotes = [];
const QUOTE_LIMIT = 1200;
// Steer (guidance) pending adoption: separate from the queue — it is in the run but not yet a message.
const guidance = [];
let lastComposedAt = 0;
$('message').addEventListener('compositionend', () => { lastComposedAt = Date.now(); });

// Queued messages sit above the composer like attachments (not sent yet): not in the message
// stream, at most 3 visible, the rest in a dialog.
const QUEUED_VISIBLE = 3;
function iconButton(name, label, onclick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'queued-action';
  button.title = label;
  button.setAttribute('aria-label', label);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  // Safari rejects external <use>: rewrite to in-document refs once the sprite loads.
  iconsReady.then(() => use.setAttribute('href', `#${name}`)).catch(() => {});
  svg.append(use);
  button.append(svg);
  button.onclick = onclick;
  return button;
}

function queuedRow(job, index) {
  const row = document.createElement('div');
  row.className = 'queued-row';
  const order = document.createElement('span');
  order.className = 'queued-order';
  order.textContent = String(index + 1);
  row.append(order);
  if (job.mode) {
    const mode = document.createElement('span');
    mode.className = 'queued-mode';
    mode.textContent = `#${tr(job.mode === 'think' ? '三思' : '计划')}`;
    row.append(mode);
  }
  const text = document.createElement('span');
  text.className = 'queued-text';
  text.textContent = job.text || job.pictures.map(p => p.file?.name || tr('附件')).join(' · ');
  row.append(text);

  const actions = document.createElement('div');
  actions.className = 'queued-actions';
  const locked = sending || creating;
  const steerable = !!runId && !job.mode && !job.pictures.length && !job.failed;
  const insert = iconButton('i-insert', tr("改成引导"), () => {
    if (!steerable || !runId || !queued.includes(job)) return;
    void deliver(job, runId);
  });
  insert.disabled = locked || !steerable;
  const edit = iconButton('i-compose', tr("改这条"), () => {
    if (sending || !queued.includes(job)) return;
    // Never overwrite another draft. Swap it into this slot for later editing.
    const draft = snapshot();
    const occupied = draft.text || draft.pictures.length || draft.quotes.length || draft.mode;
    queued.splice(queued.indexOf(job), 1, ...(occupied ? [{ ...draft, held: true }] : []));
    forgetRequest(job);
    restore(job);
    queueSheet?.close();
    paintQueued();
    $('message').focus();
  });
  const remove = iconButton('i-close', tr("删掉这条"), () => {
    if (sending || !queued.includes(job)) return;
    queued.splice(queued.indexOf(job), 1);
    for (const item of job.pictures) if (item.url) URL.revokeObjectURL(item.url);
    forgetRequest(job);
    paintQueued();
  });
  edit.disabled = remove.disabled = locked;
  if (job.failed || job.held) {
    row.className += job.failed ? ' failed' : '';
    if (job.failed) text.textContent = tr("发送失败") + ' · ' + text.textContent;
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'queued-retry';
    retry.textContent = job.failed ? tr("重试") : tr("发送");
    const target = job.request?.targetRunId;
    retry.disabled = locked || (!job.text.trim() && !job.pictures.length) ||
      (target ? runId !== target : !!runId || !available || index !== 0);
    retry.onclick = () => {
      if (target) {
        if (runId === target) void deliver(job, target);
        return;
      }
      if (queued[0] !== job || runId || !available || sending) return;
      job.failed = job.held = false;
      void flushQueued();
    };
    if (!target || runId === target) actions.append(retry);
  } else if (steerable) actions.append(insert);
  actions.append(edit, remove);
  row.append(actions);
  return row;
}

let queueSheet = null;
function openQueueSheet() {
  if (!queued.length) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'hub-dialog queued-sheet';
  const title = document.createElement('h2');
  title.textContent = tr("排队中的消息");
  dialog.append(title);
  const list = document.createElement('div');
  list.className = 'queued-box';
  queued.forEach((job, index) => list.append(queuedRow(job, index)));
  dialog.append(list);
  queueSheet = dialog;
  const menu = document.createElement('menu');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'hub-btn';
  close.textContent = tr("关闭");
  close.onclick = () => dialog.close();
  menu.append(close);
  dialog.append(menu);
  dialog.addEventListener('close', () => { if (queueSheet === dialog) queueSheet = null; dialog.remove(); });
  document.body.append(dialog);
  dialog.showModal();
}

function paintGuidance() {
  let note = $('guidanceNote');
  if (!note) {
    note = document.createElement('p');
    note.id = 'guidanceNote';
    note.className = 'guidance-note';
    $('composer').before(note);
  }
  note.hidden = guidance.length === 0;
  note.textContent = guidance.length ? tr("已引导 {0} 条，等待采纳", [guidance.length]) : '';
}

function composeWithQuotes(text, selection = quotes) {
  if (!selection.length) return text;
  const block = selection.map(quote => quote.split('\n').map(line => `> ${line}`).join('\n')).join('\n>\n');
  return text ? `${block}\n\n${text}` : block;
}

function addQuote(raw) {
  const text = String(raw || '').trim();
  if (!text) return;
  const capped = text.length > QUOTE_LIMIT ? `${text.slice(0, QUOTE_LIMIT)}…` : text;
  if (!quotes.includes(capped)) quotes.push(capped);
  paintQuotes();
  $('message')?.focus();
}

function paintQuotes() {
  const box = $('quotes');
  if (!box) return;
  box.replaceChildren();
  box.hidden = quotes.length === 0;
  quotes.forEach((text, index) => {
    const row = document.createElement('div');
    row.className = 'quote-row';
    const flat = text.replace(/\s+/g, ' ');
    const label = document.createElement('span');
    label.className = 'quote-text';
    label.textContent = tr('引用：{0}', [flat.length > 42 ? `${flat.slice(0, 42)}…` : flat]);
    const drop = document.createElement('button');
    drop.type = 'button';
    drop.className = 'quote-drop';
    drop.setAttribute('aria-label', tr('取消引用'));
    drop.textContent = '×';
    drop.onclick = () => { quotes.splice(index, 1); paintQuotes(); };
    row.append(label, drop);
    box.append(row);
  });
}

// Selecting text in a message floats a small Quote button below the selection;
// the browser's own menu is not ours to control, so position it ourselves.
function initQuoteSelection() {
  const pill = $('quotePill'), pane = $('messages');
  if (!pill || !pane) return;
  const hide = () => { pill.hidden = true; pill.dataset.text = ''; };
  const sync = () => {
    // On touch, long-press selects words and the popup would cover them: let the system menu go first.
    if (window.matchMedia?.('(hover: none)').matches) { hide(); return; }
    const selection = window.getSelection?.();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) { hide(); return; }
    const range = selection.getRangeAt(0);
    const text = String(selection.toString() || '').trim();
    if (!text || !pane.contains(range.commonAncestorContainer)) { hide(); return; }
    const rect = range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) { hide(); return; }
    pill.dataset.text = text.slice(0, QUOTE_LIMIT);
    pill.hidden = false;
    const host = pane.getBoundingClientRect();
    const top = rect.bottom - host.top + pane.scrollTop + 6;
    const left = Math.min(Math.max(rect.left - host.left, 4), Math.max(host.width - 64, 4));
    pill.style.top = `${top}px`;
    pill.style.left = `${left}px`;
  };
  document.addEventListener('selectionchange', sync);
  pane.addEventListener('mouseup', () => setTimeout(sync, 0));
  pane.addEventListener('scroll', hide, { passive: true });
  pill.addEventListener('mousedown', event => event.preventDefault());
  pill.addEventListener('click', () => {
    const text = pill.dataset.text || '';
    window.getSelection?.()?.removeAllRanges();
    hide();
    addQuote(text);
  });
}

function paintQueued() {
  if (queueSheet?.open) {
    if (!queued.length) queueSheet.close();
    else queueSheet.querySelector('.queued-box').replaceChildren(...queued.map(queuedRow));
  }
  let box = $('queuedBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'queuedBox';
    box.className = 'queued-box';
    $('composer').before(box);
  }
  box.replaceChildren();
  box.hidden = queued.length === 0;
  queued.slice(0, QUEUED_VISIBLE).forEach((job, index) => box.append(queuedRow(job, index)));
  if (queued.length > QUEUED_VISIBLE) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'queued-more';
    more.textContent = tr("还有 {0} 条排队中的消息", [queued.length - QUEUED_VISIBLE]);
    more.onclick = openQueueSheet;
    box.append(more);
  }
  // With a queue, hint how to steer — same wording as the client.
  // A run is going and this is another chat: read-only (like the Mac).
  const field = $('message');
  if (field) {
    field.placeholder = browsing()
      ? tr("正在浏览；任务仍在进行，完成后可在此继续对话")
      : queued.length
        ? tr("已排队 {0} 条，⌘回车可当场引导", [queued.length])
        : tr("跟 pupu 说句话…");
  }
}

function paintSend() {
  $('send').disabled = creating || (!available && !runId) || browsing();
}

let deliveryVersion = 0;
function snapshot() {
  return { sessionId: current, text: $('message').value, pictures: [...staged], mode: turnMode, quotes: [...quotes] };
}
function restore(draft) {
  $('message').value = draft?.text || '';
  staged = draft?.pictures || [];
  turnMode = draft?.mode || null;
  quotes.splice(0, quotes.length, ...(draft?.quotes || []));
  grow(); renderStaged(); paintQuotes(); paintModes();
}

function forgetRequest(job) {
  if (pending.delete(job.request?.requestId)) persistPending();
}

function reconcile(receipts) {
  for (const request of pending.values()) reconcileRequest(request, receipts);
}
function reconcileRequest(request, receipts) {
  const queue = request.sessionId === current ? queued : drafts.get(request.sessionId)?.queued;
  const job = queue?.find(item => item.request?.requestId === request.requestId);
  if (receipts.some(r => r.requestId === request.requestId)) {
    if (job) queue.splice(queue.indexOf(job), 1);
    forgetRequest({ request });
    if (current === request.sessionId) { refreshNeeded = true; error(''); paintQueued(); }
  } else if (!job && current === request.sessionId) {
    // Reload after an uncertain delivery: offer the original id, never resend automatically.
    const pictures = (request.attachments || []).map(item => {
      const bytes = Uint8Array.from(atob(item.bytesBase64), c => c.charCodeAt(0));
      const file = new File([bytes], item.name, { type: item.mime });
      return { file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null };
    });
    queued.unshift({ request, text: request.message, sessionId: current, pictures, quotes: [],
      mode: request.mode, failed: true });
    paintQueued();
  }
}

// One immutable job owns its target, quoted words, files, and retry identity.
async function deliver(job, targetRunId = null) {
  if (sending || creating || job.sessionId !== current || !queued.includes(job)) return;
  sending = true;
  schedulePoll();
  $('composer').classList.toggle('sending', true);
  ++deliveryVersion;
  ++viewGeneration;
  paintQueued();
  try {
    const body = composeWithQuotes(job.text.trim(), job.quotes);
    if (!job.request) {
      const attachments = [];
      let total = 0;
      for (const item of job.pictures) {
        const attachment = await encodeAttachment(item.file);
        const size = attachment.bytesBase64.length * 3 / 4 - (attachment.bytesBase64.match(/=*$/)?.[0].length || 0);
        total += size;
        if (size > 10485760 || total > 20971520) throw Error(tr('一次最多 5 个文件，单个 10 MB，合计 20 MB。'));
        attachments.push({ ...attachment, id: crypto.randomUUID() });
      }
      job.request = { requestId: crypto.randomUUID(), sessionId: job.sessionId, message: body,
        ...(job.spaceContext && {spaceContext:job.spaceContext}),
        ...(attachments.length ? { attachments } : {}), ...(job.mode ? { mode: job.mode } : {}),
        ...(targetRunId ? { steer: true, targetRunId } : {}) };
    }
    if (!targetRunId) {
      pending.set(job.request.requestId, job.request);
      persistPending();
    }
    const response = await api('send', job.request, 120000);
    if (targetRunId) {
      if (!response.steered || response.runId !== targetRunId) throw Error(tr('发送失败'));
      guidance.push(body);
      paintGuidance();
    } else {
      if (!response.runId || response.steered) throw Error(tr('发送失败'));
      runId = ownRunId = response.runId;
      activeRunSession = job.sessionId;
      if (!response.duplicate) {
        const row = bubble('user', body, { images: job.pictures.filter(p => p.url).map((item, index) => ({ index, url: item.url })), mode: job.mode });
        for (const item of job.pictures) if (!item.url) row.append(node('div', 'file-name', item.file.name));
        if (job.pictures.length) showAttachmentStatus(job.request.attachments.map(a => ({ name: a.name, status: 'prepared' })), response.runId);
      }
      else refreshNeeded = true;
    }
    forgetRequest(job);
    queued.splice(queued.indexOf(job), 1);
    error('');
  } catch (e) {
    // A rejected steer must not turn into an automatic new task when the run ends.
    job.failed = true;
    error(e.message);
  } finally {
    sending = false;
    schedulePoll(true);
    $('composer').classList.toggle('sending', false);
    ++deliveryVersion;
    settleChoices();
    paintSend();
    paintQueued();
  }
}

function submit(steer = false) {
  if (!current || creating || (!runId && !available && !sending)) return;
  // A run is going and this is another chat: view only, cannot send (like the Mac).
  if (browsing()) { error(tr('正在浏览；任务仍在进行，完成后可在此继续对话')); return; }
  endDictation(true);
  const job = snapshot();
  if (!job.text.trim() && !job.pictures.length) return;
  job.text = job.text.trim();
  if (spaceDraft?.sessionId === current) {
    if (!steer && job.text.includes(spaceDraft.draft)) job.spaceContext = spaceDraft.context;
    spaceDraft = null;
  }
  queued.push(job);
  restore();
  paintQueued();
  if (steer && runId && !sending && !job.mode && !job.pictures.length) return deliver(job, runId);
  return flushQueued();
}
$('composer').onsubmit = e => { e.preventDefault(); return submit(); };

$('message').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  if (Date.now() - lastComposedAt < 40 || event.shiftKey || event.altKey) return;
  event.preventDefault();
  void submit(event.metaKey || event.ctrlKey);
});

function flushQueued() {
  const job = queued[0];
  if (!job || job.failed || job.held || job.request?.steer || sending || runId || creating || !available) return;
  return deliver(job);
}

$('stop').onclick = async () => { if (runId) await api('stop', { runId }).catch(e => error(e.message)); };
function showFolders() {
  $('folders').showModal();
  if (linuxHost && !$('folderForm').hidden) void workspaceAccess();
}

async function workspaceAccess(action = 'list', fields = {}) {
  const panel = $('workspaceAccess');
  if (panel.getAttribute('aria-busy') === 'true') return;
  panel.setAttribute('aria-busy', 'true');
  try {
    const state = await api('linux/workspace', {action, ...fields});
    if ($('folderForm').hidden) return;
    if (action === 'add') $('folderPath').value = '';
    const list = $('folderList');
    list.replaceChildren();
    const row = (parent, label, name, run) => {
      const item = node('div', 'workspace-row');
      item.append(node('span', '', label));
      if (run) {
        const button = node('button', '', name);
        button.onclick = () => { if (confirm(name + '？\n' + label)) void run(); };
        item.append(button);
      }
      parent.append(item);
    };
    state.roots.forEach((path, index) => row(list, path, tr('移除'),
      index ? () => workspaceAccess('remove', {path}) : null));
    if (state.parents.length) list.append(node('small', '', tr('可授权的父目录') + ' · ' + state.parents.join(' · ')));
    const modes = {write:tr('读写'),read:tr('只读'),install:tr('安装')};
    const channels = {web:tr('网页'),weixin:tr('微信'),wecom:tr('企业微信')};
    const labels = {add:tr('添加授权'),remove:tr('移除'),revoke:tr('取消始终允许'),denied:tr('拒绝'),
      trusted:tr('始终允许的操作'), allow:tr('始终允许此文件夹'), once:tr('确认这次操作'), finish:tr('已完成')};
    panel.hidden = false;
    panel.replaceChildren(node('h3', '', tr('命令与代码')));
    panel.append(node('p', '', [state.shell ? 'Shell · Node.js · ' + state.shell : tr('仅支持内置只读检查'),
      state.packages ? 'Python · npm · PyPI' : ''].filter(Boolean).join(' · ')));
    if (state.grants.length) panel.append(node('h3', '', tr('始终允许的操作')));
    for (const g of state.grants) row(panel, [channels[g.channel], modes[g.mode], g.root].join(' · '),
      tr('取消始终允许'), () => workspaceAccess('revoke', {id:g.id}));
    const history = node('details', 'workspace-history');
    history.append(node('summary', '', tr('操作记录')));
    for (const e of state.events) {
      const result = e.action === 'finish' && e.exitCode !== 0 ? tr('失败') + ' (' + e.exitCode + ')' : labels[e.action];
      const line = [new Date(e.at).toLocaleString(),channels[e.channel],modes[e.mode],e.program,result,e.fingerprint].filter(Boolean).join(' · ');
      const entry = node('article', '');
      entry.append(node('small', '', line), node('div', '', e.root + (e.cwd && e.cwd !== '.' ? '/' + e.cwd : '')));
      history.append(entry);
    }
    panel.append(history);
  } catch (e) { error(e.message); }
  finally { panel.removeAttribute('aria-busy'); }
}
function closeFolders() { $('folders').close(); if (foldersFromAbilities) { foldersFromAbilities = false; $('abilities').showModal(); } }
$('foldersButton').onclick = () => { foldersFromAbilities = false; $('closeFolders').textContent = tr("返回对话"); showFolders(); };
$('closeFolders').onclick = closeFolders;
$('folders').addEventListener('cancel', event => { event.preventDefault(); closeFolders(); });
$('folderForm').onsubmit = async e => { e.preventDefault(); try { await api('folder', { requestId: crypto.randomUUID(), path: $('folderPath').value }); closeFolders(); } catch(e) { error(e.message); } };


let permissionExpanded = false;
async function permissionList() {
  const result = await api('permissions', { action: 'list' });
  $('permissionList').replaceChildren();
  if (!result.items?.length) $('permissionList').textContent = tr("还没有始终允许的操作。");
  for (const item of (permissionExpanded ? result.items || [] : (result.items || []).slice(0, 5))) {
    const row = document.createElement('article');
    const details = document.createElement('details');
    const label = document.createElement('summary'); label.textContent = item.label;
    const detail = document.createElement('small'); detail.textContent = item.scope;
    const revoke = document.createElement('button'); revoke.textContent = tr("取消始终允许");
    revoke.onclick = async () => { revoke.disabled = true; try { await api('permissions', { action: 'revoke', id: item.id }); await permissionList(); } catch (e) { error(e.message); revoke.disabled = false; } };
    details.append(label, detail, revoke); row.append(details); $('permissionList').append(row);
  }
  if ((result.items || []).length > 5) {
    const more = document.createElement('button'); more.textContent = permissionExpanded ? tr("收起授权列表") : tr("查看全部 {0} 项授权", [result.items.length]);
    more.onclick = () => { permissionExpanded = !permissionExpanded; permissionList().catch(e => error(e.message)); }; $('permissionList').append(more);
  }
}
async function openPermissions(fromAbilities = false) {
  permissionsFromAbilities = fromAbilities; $('closePermissions').textContent = fromAbilities ? tr("返回能力中心") : tr("返回对话");
  $('permissions').showModal(); try { await permissionList(); } catch (e) { error(e.message); }
}
function closePermissions() { $('permissions').close(); if (permissionsFromAbilities) { permissionsFromAbilities = false; $('abilities').showModal(); } }
$('permissionsButton').onclick = () => openPermissions();
$('closePermissions').onclick = closePermissions;
$('permissions').addEventListener('cancel', event => { event.preventDefault(); closePermissions(); });

let abilityState = null;
const extensionApi = payload => api('linux/extensions', payload, 60000);
let extensionBusy = false;
async function extensionOperation(run) {
  if (extensionBusy) return;
  extensionBusy = true;
  const status = $('extensionStatus');
  status.textContent = '…';
  $('abilities').setAttribute('aria-busy', 'true');
  try { status.textContent = await run() || ''; }
  catch (e) { status.textContent = e.message; await abilityList().catch(() => {}); }
  finally { extensionBusy = false; $('abilities').removeAttribute('aria-busy'); }
}
async function confirmExtension(preview, title, warning) {
  if (preview.trusted) return 'once';
  const dialog = node('dialog', 'extension-confirm');
  const form = node('form', '');
  form.method = 'dialog';
  form.append(node('h2', '', title), node('pre', '', preview.detail));
  if (warning) form.append(node('p', '', warning));
  const choices = [['cancel', tr('取消')], ['once', tr('确认这次操作')]];
  if (preview.scope) {
    form.append(node('p', '', preview.scope));
    choices.push(['always', tr('始终允许此扩展')]);
  }
  for (const [value, label] of choices) {
    const button = node('button', '', label);
    button.value = value;
    form.append(button);
  }
  dialog.append(form);
  document.body.append(dialog);
  try {
    dialog.showModal();
    await new Promise(resolve => dialog.addEventListener('close', resolve, {once:true}));
    return dialog.returnValue;
  } finally { dialog.remove(); }
}
function changeExtension(request) {
  return extensionOperation(async () => {
    const preview = await extensionApi(request);
    const labels = { revoke:tr('取消始终允许'), install:tr('安装'), enable:tr('开启'), disable:tr('停用'), test:tr('测试连接'), update:tr('更新'), remove:tr('移除') };
    const warning = request.action === 'enable' && !preview.scope ? tr('定时任务也可使用。外部服务会收到调用参数。')
      : ['install','update'].includes(request.action) ? tr('安装或更新后默认关闭。') : '';
    if (!$('abilities').open) return;
    const choice = await confirmExtension(preview, labels[request.action], warning);
    if (!$('abilities').open || !['once','always'].includes(choice)) return;
    const result = await extensionApi({action:'apply', token:preview.token, trust:choice === 'always'});
    await abilityList();
    if (request.action === 'install') {
      $('extensionDirect').reset();
      $('extensionResults').replaceChildren();
      $('extensions').open = false;
    }
    return result.tools ? tr('已连接') + ' · ' + result.tools.length + '  ' + result.tools.join(', ') : tr('已完成');
  });
}
if (linuxHost) {
  $('extensionSearch').onsubmit = event => {
    event.preventDefault();
    const query = event.target.elements[0].value.trim();
    void extensionOperation(async () => {
      const list = $('extensionResults');
      list.replaceChildren();
      const {results, failed} = await extensionApi({action:'search', query});
      for (const entry of results) {
        const add = node('button', '', tr('安装'));
        add.onclick = () => changeExtension({...entry, action:'install'});
        const row = node('article', '');
        row.append(node('span', '', entry.title + ' · ' + (entry.url || entry.repo + '/' + entry.id)), add);
        list.append(row);
      }
      if (failed.length) return failed.join(', ') + ' · ' + tr('连接失败');
      return results.length ? '' : tr('没有找到扩展。');
    });
  };
  $('extensionDirect').onsubmit = event => {
    event.preventDefault();
    const [id, url] = event.target.elements;
    void changeExtension({action:'install', kind:'mcp', id:id.value, url:url.value.trim()});
  };
}

async function abilityList() {
  const grants = linuxHost && !$('extensions').hidden ? (await extensionApi({action:'grants'})).keys : [];
  abilityState = await api('abilities', { action: 'list' });
  $('abilityList').replaceChildren();
  const containers = new Map();
  for (const [title, ids] of [[tr("日常陪伴"), ['memory', 'network', 'scheduler']], [tr("电脑与工作"), ['files', 'commands', 'desktop', 'codex']], [tr("外部能力"), abilityState.items.filter(i => i.removable).map(i => i.id)], [tr("更多能力"), null]]) {
    const items = abilityState.items.filter(item => ids ? ids.includes(item.id) : !containers.has(item.id));
    if (!items.length) continue;
    const heading = document.createElement('h3'); heading.className = 'ability-section'; heading.textContent = title;
    const group = document.createElement('section'); group.className = 'ability-group';
    $('abilityList').append(heading, group);
    for (const item of items) containers.set(item.id, group);
  }
  for (const item of abilityState.items) {
    const row = document.createElement('article'); row.className = 'ability-row';
    const body = document.createElement('div'); body.className = 'ability-body';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('aria-hidden', 'true'); icon.classList.add('ability-icon');
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const paths = { memory: 'M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h4', files: 'M3 6h7l2 3h9v11H3z', commands: 'M3 5h18v14H3z M7 9l3 3-3 3 M13 15h4', network: 'M3 12h18 M12 3c-6 6-6 12 0 18 M12 3c6 6 6 12 0 18 M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18', desktop: 'M3 4h18v13H3z M12 17v4 M8 21h8', scheduler: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18 M12 7v5l4 2', codex: 'M8 5l-5 7 5 7 M16 5l5 7-5 7 M14 4l-4 16' };
    shape.setAttribute('d', paths[item.id] || paths.codex); icon.append(shape);
    const title = document.createElement('h3'); title.textContent = tr(item.title);
    const description = document.createElement('p'); description.title = item.description;
    const purposes = { memory: tr("记住你的偏好，在需要时想起。"), network: tr("查天气、搜信息、读网页。"), scheduler: tr("按时提醒你，或替你办事。"), files: tr("读取、查找和编辑授权文件。"), commands: tr("运行命令，协助写代码和验证。"), desktop: tr("操作 Mac 上的应用和网页。"), codex: tr("与 Codex 一起完成工作。") };
    description.textContent = purposes[item.id] || tr(item.description);
    const status = document.createElement('small'); status.textContent = tr(item.status.replace('已开启 · 使用时检查权限', '已开启')) + (item.source === 'Pupu 内置' ? '' : ` · ${item.source}`);
    const toggle = document.createElement('button'); toggle.textContent = item.enabled ? tr("停用") : tr("开启");
    toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', String(item.enabled));
    toggle.setAttribute('aria-label', `${item.enabled ? tr('关闭能力') : tr('开启')}: ${tr(item.title)}`);
    toggle.onclick = async () => {
      if (item.enabled && !confirm(tr("关闭{0}？\n{1}", [tr(item.title), tr(item.impact)]))) return;
      for (const button of $('abilityList').querySelectorAll('button')) button.disabled = true;
      try { await api('abilities', { action: 'set', abilityId: item.id, enabled: !item.enabled, revision: abilityState.revision, confirmImpact: item.enabled }); await abilityList(); }
      catch (e) { error(e.message); await abilityList().catch(() => {}); }
    };
    body.append(title, description, status); row.append(icon, body, toggle);
    if (linuxHost && item.removable) {
      const [kind, id] = item.id.split(':');
      const manage = action => changeExtension({ action, kind, id });
      toggle.disabled = $('extensions').hidden;
      toggle.onclick = () => manage(item.enabled ? 'disable' : 'enable');
      if (item.enabled && item.toolCount != null) status.textContent = tr('已连接') + ' · MCP · ' + item.toolCount;
      if (!toggle.disabled) {
        const test = node('button', '', kind === 'mcp' ? tr('测试连接') : tr('更新'));
        test.onclick = () => manage(kind === 'mcp' ? 'test' : 'update');
        const remove = node('button', '', tr('移除'));
        remove.onclick = () => manage('remove');
        body.append(test, remove);
        if (grants.includes(item.id)) {
          const revoke = node('button', '', tr('取消始终允许'));
          revoke.onclick = () => manage('revoke');
          body.append(revoke);
        }
      }
    }
    if (item.id === 'memory' || item.id === 'scheduler') {
      const jump = node('button', '', item.id === 'memory' ? tr('查看记忆') : tr('查看任务'));
      jump.onclick = item.id === 'memory' ? openMemory : openTasks;
      body.append(jump);
    }
    if (item.manage === 'permissions' && (!linuxHost || ['files','commands'].includes(item.id))) {
      const manage = document.createElement('button'); manage.textContent = tr("管理权限");
      manage.onclick = () => {
        $('abilities').close();
        if (item.id === 'files' || linuxHost) { foldersFromAbilities = true; $('closeFolders').textContent = tr("返回能力中心"); showFolders(); }
        else void openPermissions(true);
      };
      body.append(manage);
    }
    containers.get(item.id).append(row);
  }
}
$('abilitiesButton').onclick = async () => { $('abilities').showModal(); try { await abilityList(); } catch (e) { error(e.message); } };
$('refreshAbilities').onclick = () => abilityList().catch(e => error(e.message));
$('closeAbilities').onclick = () => $('abilities').close();

function connectionStatus(status) {
  const label = status === 'busy' ? tr('工作中') : status === 'offline' ? tr('等待重新连接') : tr('已连接你的 Mac');
  $('chat').dataset.connection = status;
  $('sidebar').dataset.connection = status;
  $('mobileStatus').setAttribute('aria-label', label);
  $('mobileStatus').title = label;
  $('connection').textContent = $('sideConnection').textContent = label;
  const src = status === 'busy' ? '/pupu-working.png' : '/pupu-idle.png';
  document.querySelectorAll?.('.pet').forEach(img => {
    if (img.getAttribute('src') !== src) img.src = src;
  });
}
function hintChips() {
  const bar = $('quickActions');
  $('scrollChips').hidden = bar.scrollLeft + bar.clientWidth >= bar.scrollWidth - 2;
}
$('quickActions').addEventListener('scroll', hintChips);
$('scrollChips').onclick = () => $('quickActions').scrollBy({ left: $('quickActions').clientWidth * .7 });
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(hintChips).observe($('quickActions'));

if (linuxHost) {
  const dialog = $('channelDialog');
  let generation = 0, ticket = '', pending = false, refreshTimer;
  const call = body => api('linux/channels', body, 48000);
  function clearScan() {
    ticket = '';
    $('weixinScan').hidden = $('weixinVerify').hidden = true;
    $('weixinQr').removeAttribute('src');
    $('weixinVerify').reset();
  }
  function display(items) {
    clearTimeout(refreshTimer);
    if (items.some(item => item.enabled && ['connecting','reconnecting','disconnected'].includes(item.status))) {
      refreshTimer = setTimeout(() => {
        if (!pending && !ticket && dialog.open) void run({action:'list'});
      }, 5000);
    }
    for (const item of items) {
      const box = $(item.id + 'Actions');
      box.replaceChildren();
      const labels = { online:'已连接', disabled:'未连接', expired:'登录已过期，请忘记后重新扫码。',
        connecting:'连接中', reconnecting:'等待重新连接', disconnected:'等待重新连接' };
      $(item.id + 'Status').textContent = tr(labels[item.status] || '未连接');
      if (item.id === 'wecom') $('wecomForm').hidden = item.configured;
      const action = (label, name) => {
        const button = node('button', '', tr(label));
        button.onclick = () => {
          if (name === 'forget' && !confirm(tr('忘记后需重新绑定，原会话和提醒不会转到新账号。'))) return;
          void run({action:name, channelId:item.id});
        };
        box.append(button);
      };
      if (item.configured) {
        const profile = node('div', 'profile-row');
        profile.append(node('strong','', item.owner));
        if (item.lastMessageAt) profile.append(node('small','', tr('最近访问 {0}', [new Date(item.lastMessageAt).toLocaleString(uiLocale)])));
        if (item.failed) profile.append(node('small','', tr('发送失败')));
        box.append(profile);
        if (item.status !== 'expired') action(item.enabled ? '断开' : '连接', item.enabled ? 'disconnect' : 'resume');
        action('忘记', 'forget');
      } else if (item.id === 'weixin' && !ticket) action('微信扫码连接', 'qr');
    }
  }
  async function run(body) {
    if (!dialog.open) return;
    if (pending) {
      if (body.action === 'poll') setTimeout(() => { if (ticket === body.ticket) void run(body); }, 500);
      return;
    }
    const at = generation;
    pending = true;
    $('channelError').textContent = '';
    dialog.setAttribute('aria-busy', 'true');
    const poll = () => setTimeout(() => {
      if (generation === at && ticket) void run({action:'poll', channelId:'weixin', ticket});
    }, 900);
    try {
      const data = await call(body);
      if (generation !== at) return;
      if (data.channels) {
        if (body.action === 'poll') clearScan();
        display(data.channels);
      } else if (data.ticket) {
        ticket = data.ticket;
        $('weixinActions').replaceChildren();
        $('weixinQr').src = data.image;
        $('weixinScan').hidden = false;
        $('weixinPrompt').textContent = tr('微信扫码连接');
        $('weixinScan').scrollIntoView({block:'nearest'});
        poll();
      } else if (data.status === 'need_verifycode') {
        $('weixinVerify').hidden = false;
        $('weixinPrompt').textContent = '';
        $('weixinDigits').focus();
      } else if (data.status === 'expired') {
        throw Error(tr('二维码已失效，请刷新后重试。'));
      } else {
        if (data.status === 'scaned') $('weixinPrompt').textContent = tr('等待你的确认');
        poll();
      }
    } catch (e) {
      if (generation !== at) return;
      if (body.action === 'poll') clearScan();
      $('channelError').textContent = e.message;
    } finally {
      if (generation === at) {
        pending = false;
        dialog.removeAttribute('aria-busy');
      }
    }
  }
  $('channelOpen').onclick = () => {
    returnToChat();
    endDictation(true);
    dialog.showModal();
    void run({action:'list'});
  };
  $('channelClose').onclick = () => dialog.close();
  $('channelRefresh').onclick = () => run({action:'list'});
  $('wecomForm').onsubmit = e => {
    e.preventDefault();
    if (pending) return;
    void run({action:'connect', channelId:'wecom', botId:$('wecomId').value,
      secret:$('wecomSecret').value, owner:$('wecomOwner').value});
    $('wecomSecret').value = '';
  };
  $('weixinVerify').onsubmit = e => {
    e.preventDefault();
    if (pending) return;
    void run({action:'poll', channelId:'weixin', ticket, verification:$('weixinDigits').value});
    $('weixinVerify').hidden = true;
    $('weixinVerify').reset();
  };
  dialog.onclose = () => {
    if (ticket) void call({action:'cancel', channelId:'weixin', ticket}).catch(() => {});
    generation++;
    clearTimeout(refreshTimer);
    pending = false;
    clearScan();
    $('wecomForm').reset();
    $('wecomForm').hidden = true;
    for (const id of ['weixin','wecom']) {
      $(id + 'Actions').replaceChildren();
      $(id + 'Status').textContent = '';
    }
  };
}

let modelInfo, modelGeneration = 0;
async function openLinuxSettings() {
  endDictation(true);
  const dialog = $('linuxDialog'), version = ++modelGeneration;
  for (const id of ['linuxModel','linuxProfiles','linuxAccess','linuxNew']) $(id).hidden = true;
  $('linuxError').textContent = '';
  $('linuxNotice').textContent = tr('加载中…');
  dialog.showModal();
  try {
    const info = await api('linux', {action:'list'});
    if (dialog.open && version === modelGeneration) renderLinuxModels(info);
  } catch (e) { $('linuxError').textContent = e.message; }
}

function renderLinuxModels(info) {
  modelInfo = info;
  $('linuxTitle').textContent = info.configured ? tr('模型与设备') : tr('连接第一个模型');
  $('linuxNotice').textContent = info.managed ? tr('模型由服务器环境变量管理。') : 'Linux · OpenAI API';
  $('linuxAccess').hidden = false;
  $('linuxNew').hidden = info.managed || !info.configured;
  $('linuxModel').hidden = info.configured;
  $('linuxName').value = '';
  $('linuxUrl').value = info.baseUrl || 'https://api.openai.com/v1';
  $('linuxKey').value = '';
  const list = $('linuxProfiles');
  list.hidden = !info.configured;
  list.replaceChildren();
  for (const profile of info.profiles) {
    const row = node('div','profile-row');
    const title = node('strong','',profile.model);
    if (profile.current) title.append(node('small','current-model',tr('使用中')));
    const actions = node('div','model-actions');
    const button = (label,action) => {
      const control = node('button',action === 'remove' ? 'danger' : '',label);
      control.onclick = () => {
        if (action === 'remove' && !confirm(tr('删掉这个模型设置？')+'\n'+profile.model)) return;
        if (action === 'switch' && !confirm(tr('切换到 {0}？',[profile.model])+'\n'+profile.baseUrl)) return;
        void changeLinuxModel({action,id:profile.id});
      };
      actions.append(control);
    };
    button(tr('测试连接'),'test');
    if (!profile.current && !info.managed) {
      button(tr('更换模型'),'switch');
      button(tr('移除'),'remove');
    }
    row.append(title,node('small','',profile.baseUrl),actions);
    list.append(row);
  }
  renderLinuxDevices(info.devices);
}

async function changeLinuxModel(body) {
  const dialog = $('linuxDialog');
  if (dialog.hasAttribute('aria-busy') || !modelInfo) return;
  const feedback = $('linuxError');
  const controls = dialog.querySelectorAll('button,input');
  dialog.setAttribute('aria-busy','true');
  for (const control of controls) control.disabled = true;
  feedback.textContent = '';
  $('linuxNotice').textContent = body.action === 'remove' ? tr('保存中…') : tr('我正在验证连接…');
  try {
    const info = await api('linux',{...body,revision:modelInfo.revision},45000);
    if (!dialog.open) return;
    if (body.action === 'test') {
      $('linuxNotice').textContent = tr('测试通过，当前模型未改变。');
      dialog.scrollTop = 0;
      return;
    }
    renderLinuxModels(info);
    if (body.action === 'configure') {
      dialog.close();
      showToast(tr('模型已连接'),tr('关闭'));
      void poll();
    }
  } catch (e) {
    $('linuxNotice').textContent = '';
    feedback.textContent = e.message;
    feedback.scrollIntoView({block:'nearest'});
  } finally {
    dialog.removeAttribute('aria-busy');
    for (const control of controls) control.disabled = false;
  }
}

function renderLinuxDevices(devices) {
  const list = $('linuxDevices');
  list.replaceChildren();
  for (const d of devices) {
    const row = node('div', 'device-row'), profile = node('div', 'profile-row');
    const name = [d.label || 'Web', d.current && tr('当前设备'), d.admin && tr('管理员')].filter(Boolean).join(' · ');
    profile.append(node('strong', '', name), node('small', '', tr('最近访问 {0}', [new Date(d.lastSeen).toLocaleString(uiLocale)])));
    row.append(profile);
    if (!d.current) {
      const revoke = node('button', '', tr('撤销'));
      revoke.onclick = () => {
        if (confirm(tr('撤销后，{0} 需要重新配对。', [name]))) void updateLinuxDevices({action:'revoke', id:d.id});
      };
      row.append(revoke);
    }
    list.append(row);
  }
}

async function updateLinuxDevices(body) {
  $('linuxError').textContent = '';
  try { renderLinuxDevices((await api('linux', body)).devices); }
  catch (e) { $('linuxError').textContent = e.message; }
}

function storageSize(bytes) {
  const unit = Math.min(4,Math.floor(Math.log(Math.max(1,bytes))/Math.log(1024)));
  return (bytes / 1024**unit).toLocaleString(uiLocale,{maximumFractionDigits:1})+' '+['B','KiB','MiB','GiB','TiB'][unit];
}

async function showDiagnostics() {
  const dialog = $('linuxHealth'), list = $('linuxStats');
  if (!dialog.open) dialog.showModal();
  $('healthRefresh').disabled = true;
  list.replaceChildren(node('small','',tr('加载中…')));
  try {
    const info = await api('linux',{action:'diagnostics'});
    if (!dialog.open) return;
    list.replaceChildren();
    function line(label,value) {
      const row = node('div','stat-line');
      row.append(node('span','',label),node('strong','',value));
      list.append(row);
    }
    const duration = [Math.floor(info.uptime/3600),Math.floor(info.uptime/60)%60,info.uptime%60]
      .map(v=>String(v).padStart(2,'0')).join(':');
    line('Pupu · '+info.version,info.busy ? tr('工作中') : tr('运行中'));
    line('Linux · '+info.arch,'Node.js '+info.node);
    line(tr('运行时长'),duration);
    line(tr('时区'),info.timeZone);
    line(tr('待执行'),String(info.pending));
    for (const channel of info.channels) {
      const status = {online:tr('已连接'),reconnecting:tr('等待重新连接'),connecting:tr('连接中'),expired:tr('授权已过期')};
      line(channel.id === 'weixin' ? tr('微信') : tr('企业微信'),status[channel.status] || tr('未连接'));
    }
    list.append(node('h3','',tr('资源占用')));
    line(tr('进程内存'),storageSize(info.rss));
    line(tr('应用数据'),storageSize(info.storage.data));
    line(tr('内置工作目录'),storageSize(info.storage.workspace));
    line(tr('日志'),storageSize(info.storage.logs));
    line(tr('磁盘可用'),storageSize(info.free));
    if (info.storage.partial) list.append(node('small','',tr('仅统计了部分文件。')));
    list.append(node('h3','',tr('最近 7 天的错误')));
    const phases = {setup:tr('设置'),chat:tr('对话'),think:tr('三思'),scheduler:tr('定时任务'),dream:tr('做梦'),model:tr('模型')};
    if (!info.errors.length) list.append(node('small','',tr('未发现错误记录。')));
    for (const event of info.errors) line(localTime(event.at),[phases[event.phase],event.status && 'HTTP '+event.status].filter(Boolean).join(' · '));
  } catch (e) { list.textContent = e.message; }
  finally { $('healthRefresh').disabled = false; }
}

if (linuxHost) {
  $('linuxHealthOpen').onclick = $('healthRefresh').onclick = showDiagnostics;
  $('healthClose').onclick = () => $('linuxHealth').close();
  $('settingsMemory').onclick = openMemory;
  $('settingsTasks').onclick = openTasks;
  $('linuxManage').onclick = openLinuxSettings;
  $('linuxRefresh').onclick = () => updateLinuxDevices({action:'list'});
  $('linuxClose').onclick = () => $('linuxDialog').close();
  $('linuxDialog').oncancel = event => { if ($('linuxDialog').hasAttribute('aria-busy')) event.preventDefault(); };
  $('linuxDialog').onclose = () => {
    modelGeneration++;
    modelInfo = null;
    $('linuxModel').reset();
    $('linuxProfiles').replaceChildren();
    $('linuxDevices').replaceChildren();
    if ($('settingsDialog').open) void openSettings();
  };
  $('linuxNew').onclick = () => {
    $('linuxModel').hidden = !$('linuxModel').hidden;
    if (!$('linuxModel').hidden) { $('linuxModel').scrollIntoView({block:'nearest'}); $('linuxName').focus(); }
    else $('linuxKey').value = '';
  };
  $('linuxModel').onsubmit = event => {
    event.preventDefault();
    const action = event.submitter === $('linuxTest') ? 'test' : 'configure';
    void changeLinuxModel({action,baseUrl:$('linuxUrl').value.trim(),
      model:$('linuxName').value.trim(),key:$('linuxKey').value.trim()});
  };
}

async function openSettings() {
  openPanel('settingsDialog');
  const models = $('modelList');
  models.replaceChildren();
  $('uiLanguage').value = languageOverride;
  try {
    const data = await api('query', { method: 'remote_settings' });
    const items = (data.models || []).slice().sort((a,b) => Number(b.current) - Number(a.current));
    for (const item of items) {
      const row = node('div', 'profile-row');
      row.append(node('strong', '', item.model || tr('未命名模型')), node('small', '',
        [item.provider, item.current && tr('使用中'), item.current && data.imageInput && tr('图片')].filter(Boolean).join(' · ')));
      models.append(row);
    }
    if (!items.length) models.textContent = tr(linuxHost ? '请用管理员配对码登录并配置模型。' : '请在 Mac 上检查模型设置');
  } catch { models.textContent = tr('模型列表暂时没读到，请重试。'); }
}
$('uiLanguage').onchange = async () => {
  languageOverride = $('uiLanguage').value;
  try { localStorage.setItem('pupu.uiLanguage', languageOverride); } catch {}
  applyLanguage();
  renderSessionList(); paintModes(); paintQueued(); hintChips();
  await openSettings();
};
$('sideStatus').onclick = $('mobileSettings').onclick = $('sideSettings').onclick = openSettings;
$('closeSettings').onclick = () => $('settingsDialog').close();

function staticSpace(content, parent) {
  const tags = new Set('article section div p h1 h2 h3 h4 h5 h6 strong b em i small span pre code blockquote ul ol li table thead tbody tr th td br hr'.split(' '));
  function append(parts, target) {
    for (const part of parts) {
      if (typeof part === 'string') target.append(document.createTextNode(part));
      else if (tags.has(part.tag)) {
        const element = document.createElement(part.tag);
        append(part.children, element);
        target.append(element);
      }
    }
  }
  append(content, parent);
}
const wideWindow = globalThis.matchMedia?.('(min-width:900px)');
function returnToChat() {
  stopSpaceDevices();
  for (const id of ['spacesDialog', 'settingsDialog']) if ($(id).open) $(id).close();
}
function openPanel(id) {
  if ($(id).open) return;
  returnToChat();
  endDictation(true);
  if (wideWindow?.matches) $(id).show();
  else $(id).showModal();
}
wideWindow?.addEventListener?.('change', () => {
  returnToChat();
  if (wideWindow.matches && !$('chat').hidden) void loadSpaceList();
});
function fold(button, content) {
  content.hidden = !content.hidden;
  button.setAttribute('aria-expanded', String(!content.hidden));
}
$('foldSessions').onclick = () => fold($('foldSessions'), $('sessionHost'));
$('sideSpaces').onclick = () => {
  fold($('sideSpaces'), $('sideSpaceList'));
  if (!$('sideSpaceList').hidden) void loadSpaceList();
};

let spaceDraft = null;
let spaceItems = [], selectedSpace = null, catalogVersion = 0, lastSpaceList = 0;
const spacePanels = new Map();
if (linuxHost) {
  const editor = $('spaceEditor');
  let active, mode, icon;
  function edit(next) {
    mode = next;
    const updating = mode === 'update';
    $('spaceName').value = updating ? active.title : '';
    $('spaceName').required = mode !== 'import';
    $('spaceHtml').hidden = mode !== 'create';
    $('spacePath').hidden = mode !== 'import';
    $('spaceOptions').hidden = !updating;
    $('spacePinned').checked = updating && active.pinned;
    $('spaceProblem').textContent = '';
    for (const button of editor.querySelectorAll('[data-mode]')) {
      button.hidden = button.dataset.mode === 'update' && !active;
      button.setAttribute('aria-pressed', String(mode === button.dataset.mode));
    }
    icon = updating ? active.icon || '' : '';
    const icons = $('spaceIcons');
    icons.replaceChildren();
    for (const name of ['', ...PROJECT_ICONS]) {
      const button = node('button','icon-option');
      button.type = 'button';
      button.setAttribute('aria-label',name || tr('空间'));
      button.setAttribute('aria-pressed',String(name === icon));
      button.append(sessionIcon({kind:'space', project:{icon:name}}));
      button.onclick = () => {
        icon = name;
        for (const option of icons.children) option.setAttribute('aria-pressed',String(option === button));
      };
      icons.append(button);
    }
  }
  function openEditor(item) {
    active = item;
    $('spaceHtml').value = $('spacePath').value = '';
    edit(active ? 'update' : 'create');
    editor.showModal();
  }
  $('addSpace').onclick = () => openEditor(null);
  $('manageSpace').onclick = () => openEditor(spaceItems.find(item => item.id === selectedSpace));
  for (const button of editor.querySelectorAll('[data-mode]')) button.onclick = () => edit(button.dataset.mode);
  editor.addEventListener('cancel', event => { if ($('spaceFields').disabled) event.preventDefault(); });
  $('spaceCancel').onclick = () => editor.close();
  async function apply(action) {
    const item = active;
    const body = {action,title:$('spaceName').value.trim()};
    if (action === 'create') {
      body.html = $('spaceHtml').value;
      if (!body.html.trim()) {
        const heading = node('h1','',body.title);
        body.html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
          '<style>body{font:16px system-ui;padding:5%;color-scheme:light dark}</style>' + heading.outerHTML;
      }
    }
    if (action === 'import') body.path = $('spacePath').value.trim();
    if (action === 'update') Object.assign(body,{spaceId:item.id,icon,pinned:$('spacePinned').checked});
    if (action === 'remove') {
      if (!confirm(tr('把这个空间从侧栏移除？'))) return;
      body.spaceId = item.id;
    }
    if (action === 'create' && new TextEncoder().encode(body.html).length > 163840 ||
        action === 'import' && !body.path) {
      $('spaceProblem').textContent = action === 'create' ? tr('请填写 HTML，最多 160 KB。') : tr('目录路径');
      return;
    }
    $('spaceFields').disabled = true;
    try {
      const result = await api('linux/spaces',body);
      if (action === 'remove') {
        try { localStorage.removeItem(accessKey(item.id)); } catch {}
      }
      editor.close();
      await loadSpaceList();
      const saved = spaceItems.find(i => i.id === result.spaceId);
      if (saved) await showSpace(saved);
    } catch (e) { $('spaceProblem').textContent = e.message; }
    finally { $('spaceFields').disabled = false; }
  }
  $('spaceForm').onsubmit = e => { e.preventDefault(); void apply(mode); };
  $('spaceRemove').onclick = () => apply('remove');
  async function ask(refresh) {
    if (!current) {
      try { await sessions(); }
      catch (e) { $('spaceProblem').textContent = e.message; return; }
      if (!current || !editor.open) return;
    }
    const panel = spacePanels.get(active.id);
    editor.close();
    returnToChat();
    const message = $('message');
    const draft = refresh ? tr('请按空间「{0}」的刷新配置更新数据。',[active.title])
      : tr('请修改空间「{0}」',[active.title]);
    spaceDraft = {sessionId:current,draft,context:{spaceId:active.id,state:panel?.context}};
    message.value = [message.value,draft].filter(Boolean).join('\n');
    grow();
    message.focus();
  }
  $('spaceAsk').onclick = () => ask(false);
  $('spaceUpdate').onclick = () => ask(true);

}

function discardSpace(id) {
  if (id === selectedSpace) $('spaceAccess').close();
  const panel = spacePanels.get(id);
  panel?.cancel?.();
  panel?.remove();
  spacePanels.delete(id);
}
let spaceDevice = '';
const accessKey = id => 'pupu.space.permissions.' + JSON.stringify([spaceDevice,id]);
function accessChoices(id) {
  try {
    if (!spaceDevice) return null;
    const values = JSON.parse(localStorage.getItem(accessKey(id)) || '{}');
    return values && typeof values === 'object' && !Array.isArray(values) ? values : null;
  } catch { return null; }
}
function spaceRights(panel, choices, key) {
  const rights = new Map([
    ['external', tr('打开外部链接')], ['copy', tr('写入剪贴板')], ['download', tr('下载文件')],
  ]);
  rights.set('camera',tr('使用摄像头'));
  rights.set('microphone',tr('使用麦克风'));
  rights.set('pickFiles',tr('读取所选文件'));
  rights.set('location', tr('获取此设备的位置'));
  for (const name of new Set([...Object.keys(choices || {}),key])) {
    if (name?.startsWith('embed:')) rights.set(name,tr('嵌入 {0}',[name.slice(6)]));
    if (name?.startsWith('network:')) rights.set(name,tr('访问 {0}',[name.slice(8)]));
  }
  if (!$('linuxManage').hidden) {
    for (const id of panel.taskIds || []) rights.set('task:' + id, tr('运行任务 {0}', [id]));
  }
  return rights;
}
function accessDefault(key) { return ['external','download','copy'].includes(key) ? 'allow' : 'ask'; }

// Decisions live in the paired browser, outside the space's own storage.
function spaceAccess(panel, space, key, detail, valid) {
  const dialog = $('spaceAccess'), rows = $('spaceAccessRows'), buttons = $('spaceAccessButtons');
  const choices = accessChoices(space.id), rights = spaceRights(panel,choices,key);
  if (dialog.open || (key && !rights.has(key))) return false;
  if (key) {
    const mode = choices ? choices[key] ?? accessDefault(key) : 'ask';
    if (mode === 'allow') return true;
    if (mode === 'block') {
      if (!key.startsWith('network:')) showToast(tr('已在空间权限中拒绝'), tr('关闭'));
      return false;
    }
  }
  const storageKey = accessKey(space.id);
  const current = () => accessKey(space.id) === storageKey && spacePanels.get(space.id) === panel &&
    selectedSpace === space.id && $('spacesDialog').open && (!valid || valid());
  $('spaceAccessName').textContent = space.title;
  $('spaceAccessTitle').textContent = key ? tr('允许此空间执行以下操作吗？') : tr('空间权限');
  $('spaceAccessError').textContent = '';
  rows.replaceChildren();
  buttons.replaceChildren();
  function save(next) {
    if (!current()) { dialog.close(); return false; }
    try {
      if (!spaceDevice) throw Error();
      if (!key) panel.stopDevices?.();
      if (next) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
      panel.querySelector('.space-outbound')?.remove();
      return true;
    } catch { $('spaceAccessError').textContent = tr('无法保存权限'); return false; }
  }
  function button(id, label, action, primary = false) {
    const el = node('button', primary ? 'primary' : '', label);
    el.id = id;
    el.onclick = action;
    buttons.append(el);
  }
  if (!key) {
    const fields = new Map();
    for (const [name, title] of rights) {
      const row = node('label','',title), select = node('select','');
      for (const [value, label] of [['ask',tr('每次询问')],['allow',tr('始终允许')],['block',tr('拒绝')]])
        select.add(new Option(label,value));
      select.value = choices?.[name] ?? accessDefault(name);
      fields.set(name, select);
      row.append(select);
      rows.append(row);
    }
    button('resetAccess', tr('恢复默认权限'), () => { if (save(null)) dialog.close(); });
    button('cancelAccess', tr('取消'), () => dialog.close());
    button('saveAccess', tr('保存'), () => {
      const next = Object.fromEntries([...fields].map(([k,field]) => [k,field.value]));
      if (save(next)) dialog.close();
    }, true);
    dialog.showModal();
    return;
  }
  rows.append(node('strong','',rights.get(key)));
  if (detail) rows.append(node('p','',detail));
  return new Promise(resolve => {
    dialog.onclose = () => {
      if (dialog.open) return;
      dialog.onclose = null;
      resolve(false);
    };
    const decide = mode => {
      if (!current()) return dialog.close();
      const latest = accessChoices(space.id);
      if (latest?.[key] !== choices?.[key]) return dialog.close();
      if (mode !== 'once' && !save({...latest, [key]:mode})) return;
      resolve(mode !== 'block');
      dialog.close();
    };
    button('blockAccess', tr('拒绝'), () => decide('block'));
    button('allowAccess', tr('始终允许'), () => decide('allow'));
    button('onceAccess', tr('仅允许这一次'), () => decide('once'), true);
    dialog.showModal();
  });
}
$('spacePermissions').onclick = () => {
  const panel = spacePanels.get(selectedSpace), space = spaceItems.find(s => s.id === selectedSpace);
  if (panel && space) spaceAccess(panel,space);
};
function clearSpaces() {
  $('spaceAccess').close();
  ++catalogVersion;
  for (const id of spacePanels.keys()) discardSpace(id);
  spaceDraft = null;
  spaceItems = [];
  selectedSpace = null;
  lastSpaceList = 0;
  for (const id of ['sideSpaceList', 'spaceList', 'spaceTabs', 'spacePage']) $(id).replaceChildren();
}
function paintSpaces() {
  const selected = spacePanels.get(selectedSpace);
  $('spacePermissions').hidden = !selected;
  $('spaceFallback').hidden = !selected;
  $('spaceFallback').textContent = selected?.preview ? tr('返回交互页面') : tr('只读预览');
  $('refreshSpaces').title = tr('重新加载页面');
  const side = $('sideSpaceList'), list = $('spaceList'), tabs = $('spaceTabs');
  for (const container of [side, list, tabs]) container.replaceChildren();
  if (!spaceItems.length) side.append(node('small', 'empty', tr('还没有空间，导入一个网页即可')));
  for (const item of spaceItems) {
    const sub = [item.pinned && tr('置顶'), item.updated && tr('有更新'), localTime(item.updatedAt)].filter(Boolean).join(' · ');
    for (const target of [side, list]) {
      const button = node('button', 'space-entry');
      button.setAttribute('aria-pressed', String(item.id === selectedSpace && $('spacesDialog').open));
      button.title = sub;
      if (target === side) button.append(sessionIcon({ kind:'space', project:{ icon:item.icon } }));
      button.append(node('span', 'title', item.title));
      if (target === list) button.append(node('small', '', sub));
      if (item.updated && target === side) button.append(node('span', 'unread', tr('有更新')));
      button.onclick = () => showSpace(item);
      target.append(button);
    }
  }
  for (const [id, panel] of spacePanels) {
    panel.hidden = id !== selectedSpace;
    if (panel.hidden || !$('spacesDialog').open) panel.stopDevices?.();
    const item = spaceItems.find(s => s.id === id);
    if (!item) continue;
    const tab = node('div', 'space-tab');
    const title = node('button', 'title', item.title);
    title.setAttribute('aria-pressed', String(id === selectedSpace));
    title.onclick = () => showSpace(item);
    const close = node('button', 'tab-close', '×');
    close.setAttribute('aria-label', tr('关闭') + ' ' + item.title);
    close.onclick = async () => {
      if (panel.flush && !await panel.flush()) return;
      discardSpace(id);
      if (selectedSpace !== id) return paintSpaces();
      const next = spaceItems.find(s => spacePanels.has(s.id));
      if (next) return showSpace(next);
      selectedSpace = null;
      returnToChat();
    };
    tab.append(title, close); tabs.append(tab);
    if (id === selectedSpace) title.scrollIntoView?.({ block:'nearest', inline:'nearest' });
  }
}
async function loadSpaceList() {
  const version = ++catalogVersion;
  lastSpaceList = Date.now();
  try {
    const { items } = await api('query', { method: 'list_spaces' });
    if (version !== catalogVersion || !Array.isArray(items)) return;
    spaceItems = items;
    for (const id of spacePanels.keys()) if (!items.some(s => s.id === id)) discardSpace(id);
    if (selectedSpace && !items.some(s => s.id === selectedSpace)) selectedSpace = null;
    paintSpaces();
    const selected = items.find(item => item.id === selectedSpace);
    const panel = spacePanels.get(selectedSpace);
    if (selected && panel && !linuxHost && selected.updatedAt && panel.updatedAt !== selected.updatedAt) {
      panel.changed = true;
      updateSpaceNotice(panel,selected);
    }
    if (linuxHost && selected && panel && !panel.preview && panel.fingerprint !== selected.fingerprint &&
        !panel.unsaved?.() && $('spacesDialog').open) {
      await showSpace(selected);
    }
    if (!selectedSpace && $('spacesDialog').open) {
      if (items.length) await showSpace(items[0]);
      else $('spacePage').textContent = tr('还没有空间，导入一个网页即可');
    }
  } catch {
    if (version !== catalogVersion) return;
    const retry = node('button', 'space-entry', tr('空间暂时无法预览') + ' · ' + tr('刷新'));
    retry.onclick = loadSpaceList;
    $('sideSpaceList').replaceChildren(retry);
    if (!selectedSpace) $('spacePage').textContent = tr('空间暂时无法预览');
  }
}

function updateSpaceNotice(panel,space) {
  if (!panel.changed || panel.querySelector('.space-changed')) return;
  const update = node('button','space-changed',tr('空间已更新，点击重新加载'));
  update.onclick = () => showSpace(space,'reload');
  panel.prepend(update);
}

// The parent owns the space id. No frame can choose another storage target or issue a command.
function spaceBridge(panel, space, bundle, port) {
  const status = node('small', 'space-warning');
  status.hidden = true;
  status.setAttribute('role','status');
  panel.append(status);
  const retry = node('button','space-retry',tr('重试'));
  let revision = bundle.storageRevision, queued, writing, failed, replaceFailed = false, lastTask = 0;
  function notice(text) {
    status.hidden = !text;
    status.textContent = text;
  }
  async function drain() {
    while (failed || queued) {
      const storage = failed || queued;
      const replay = !!failed;
      if (!replay) queued = null;
      try {
        const result = await api('linux/spaces',{action:'save',spaceId:space.id,storageRevision:revision,storage,retry:replay});
        failed = null;
        revision = result.storageRevision;
        bundle.storageRevision = revision;
        bundle.storage = storage;
      } catch (e) {
        const conflict = e.code === 'SPACE_CONFLICT', quota = e.code === 'SPACE_QUOTA';
        failed = storage;
        replaceFailed = quota || conflict;
        notice(tr('未保存') + ' · ' + e.message);
        if (!conflict && !quota) status.append(retry);
        // A smaller subsequent edit can recover from the quota error.
        if (quota && queued) { failed = null; continue; }
        return;
      }
    }
    notice('');
  }
  function save() {
    if (writing) return;
    notice(tr('保存中…'));
    writing = drain().finally(() => { writing = null; });
  }
  retry.onclick = save;
  panel.flush = async () => {
    while (writing) await writing;
    return !failed || confirm(tr('未保存的修改将丢失，继续吗？'));
  };
  panel.unsaved = () => !!writing || !!failed;
  port.onmessage = ({data}) => {
    if (!data || spacePanels.get(space.id) !== panel) return;
    if (data.type === 'storage' && Array.isArray(data.storage)) {
      queued = data.storage;
      if (failed && replaceFailed) failed = null;
      save();
    }
    if (data.type === 'context') panel.context = data.state;
    if (selectedSpace !== space.id || !$('spacesDialog').open) return;
    if (data.type === 'task' && !$('linuxManage').hidden && typeof data.taskId === 'string' &&
        /^[A-Za-z0-9_-]{1,64}$/.test(data.taskId) && Date.now() - lastTask > 3000) {
      lastTask = Date.now();
      if (panel.taskIds?.includes(data.taskId)) {
        void api('linux/spaces',{action:'trigger',confirmed:true,spaceId:space.id,taskId:data.taskId})
          .then(() => error(tr('已触发'))).catch(e => error(e.message));
      }
    }
  };
}

function spaceLink(panel, raw) {
  let url;
  try { url = new URL(raw); } catch { return error(tr('无法打开这个链接')); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.href.length > 8192)
    return error(tr('无法打开这个链接'));
  const link = node('a', 'space-outbound', url.hostname + ' ↗');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const key = accessKey(selectedSpace);
  const original = accessChoices(selectedSpace)?.external;
  link.onclick = event => {
    if (key !== accessKey(selectedSpace) || accessChoices(selectedSpace)?.external !== original) event.preventDefault();
  };
  // Mobile browsers can require a fresh tap in the top-level document.
  panel.querySelector('.space-outbound')?.remove();
  panel.append(link);
  link.click();
  const hide = () => link.remove();
  window.addEventListener('blur', hide, {once:true});
  setTimeout(() => { window.removeEventListener('blur',hide); hide(); }, 6000);
}

function spaceDownload(data) {
  if (typeof data.name !== 'string' || typeof data.base64 !== 'string' || data.base64.length > 22369624)
    return error(tr('空间暂时无法预览'));
  const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes], {type:'application/octet-stream'}));
  link.download = data.name;
  $('spacesDialog').append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function spaceRead(panel, space, data, valid) {
  if (!valid()) return {error:1};
  const location = data.type === 'location';
  let domain;
  if (!location) {
    const url = new URL(data.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname)) return {error:1};
    domain = url.hostname;
  }
  const embed = data.type === 'embed';
  const key = location ? 'location' : (embed ? 'embed:' : 'network:') + domain;
  const detail = location ? tr('使用当前设备的位置，需要系统授权。') : tr('由 Pupu 所在设备向此域名发送只读请求。');
  if (!await spaceAccess(panel,space,key,detail,valid) || !valid()) return {error:1};
  const mode = accessChoices(space.id)?.[key];
  const current = () => valid() && accessChoices(space.id)?.[key] === mode;
  if (!location) {
    const result = await api('query',{method:'space_resource',spaceId:space.id,url:data.url,domain,embed,imageOnly:data.imageOnly === true},18000);
    return current() ? result : {error:1};
  }
  if (!window.isSecureContext || !navigator.geolocation) {
    showToast(tr('定位需要 HTTPS 或本机浏览器支持'),tr('关闭'));
    return {error:2};
  }
  return new Promise(resolve => navigator.geolocation.getCurrentPosition(({coords,timestamp})=>{
    const {latitude,longitude,accuracy} = coords;
    resolve(current() ? {coords:{latitude,longitude,accuracy},timestamp} : {error:1});
  }, e=>resolve({error:e.code}),{timeout:15000,maximumAge:0}));
}

// Keep input and capture in the viewing browser. The sandbox receives only
// selected files and live frames, with no access to device identifiers.
function installSpaceDevices(panel,space,port,active) {
  let generation = 0, session = 0, device, picker;
  const valid = () => active() && !document.hidden;
  function stop() {
    generation++;
    picker?.();
    const old = device;
    device = null;
    if (!old) return;
    clearInterval(old.interval);
    old.stream.getTracks().forEach(track=>track.stop());
    old.processor?.disconnect();
    old.audio?.close().catch(()=>{});
    if (old.video) old.video.srcObject = null;
    port.postMessage({type:'mediaData',session:old.session,stopped:true});
    if ($('stopSpaceMedia').onclick === stop) {
      $('stopSpaceMedia').hidden = true;
      $('stopSpaceMedia').onclick = null;
    }
  }
  panel.stopDevices = stop;
  function select(data,current) {
    return new Promise(resolve=>{
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = data.multiple === true;
      input.accept = String(data.accept || '').slice(0,1024);
      const finish = () => {
        if (picker !== finish) return;
        const files = [...input.files];
        picker = null;
        input.remove();
        resolve(current() && files.length ? {files} : {error:1});
      };
      input.onchange = input.oncancel = picker = finish;
      input.hidden = true;
      $('spacesDialog').append(input);
      input.click();
    });
  }
  async function capture(data,current) {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      showToast(tr('摄像头和麦克风需要 HTTPS 及浏览器支持'),tr('关闭'));
      return {error:2};
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      video:data.camera ? {width:{ideal:640},height:{ideal:480},frameRate:{ideal:20}} : false,
      audio:data.microphone === true,
    });
    if (!current()) { stream.getTracks().forEach(t=>t.stop()); return {error:1}; }
    const source = device = {stream,session:++session};
    const send = (packet,transfer) => {
      if (device !== source || !current()) { packet.bitmap?.close(); return; }
      port.postMessage({type:'mediaData',session:source.session,...packet},transfer);
    };
    $('stopSpaceMedia').hidden = false;
    $('stopSpaceMedia').onclick = stop;
    for (const track of stream.getTracks()) track.onended = () => { if (device === source) stop(); };
    if (data.camera) {
      const video = source.video = document.createElement('video');
      video.muted = video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (!current()) return {error:1};
      let drawing = false;
      source.interval = setInterval(async ()=>{
        if (!current()) { if (device === source) stop(); return; }
        if (drawing || video.readyState < 2) return;
        drawing = true;
        try {
          const bitmap = await createImageBitmap(video);
          send({bitmap},[bitmap]);
        } catch { if (device === source) stop(); }
        finally { drawing = false; }
      },50);
    }
    if (data.microphone) {
      const audio = source.audio = new AudioContext();
      const processor = source.processor = audio.createScriptProcessor(2048,1,1);
      audio.createMediaStreamSource(stream).connect(processor);
      processor.onaudioprocess = event=>{
        const samples = event.inputBuffer.getChannelData(0).slice();
        send({samples,rate:audio.sampleRate},[samples.buffer]);
      };
      processor.connect(audio.destination);
      await audio.resume();
    }
    return {session:source.session,width:source.video?.videoWidth,height:source.video?.videoHeight};
  }
  return async data=>{
    if (data.type === 'stopMedia') {
      if (!device || data.session !== device.session) return;
      if (!data.kind) return stop();
      for (const track of device.stream.getTracks()) if (track.kind === data.kind) track.stop();
      if (data.kind === 'video') clearInterval(device.interval);
      if (data.kind === 'audio') device.processor?.disconnect();
      if (!device.stream.active) stop();
      return;
    }
    const file = data.type === 'pickFiles';
    if (!file) stop();
    const token = generation, current = () => valid() && token === generation;
    const deadline = setTimeout(()=>{
      if (token === generation) stop();
    },115000);
    const keys = file ? ['pickFiles'] : ['camera','microphone'].filter(k=>data[k] === true);
    const detail = file ? tr('每次都由你选择文件。') : tr('仅在当前空间使用，离开时停止。');
    const reply = result => port.postMessage({type:'readResult',id:data.id,result});
    try {
      if (!keys.length) return reply({error:1});
      for (const key of keys) {
        if (!current() || !await spaceAccess(panel,space,key,detail,current) || !current()) return reply({error:1});
      }
      const result = file ? await select(data,current) : await capture(data,current);
      reply(current() ? result : {error:1});
    } catch (e) {
      if (!file && token === generation) stop();
      reply({error:e.name === 'NotAllowedError' ? 1 : 2});
    } finally { clearTimeout(deadline); }
  };
}

function mountSpace(panel, space, bundle, pages, session = []) {
  const entry = (bundle.entryPath || 'index.html').split('/').map(encodeURIComponent).join('/');
  pages ??= [new URL(entry, 'https://space.invalid/').href];
  return new Promise((resolve, reject) => {
    const frame = node('iframe', 'space-frame');
    frame.title = space.title;
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    const channel = new MessageChannel();
    panel.taskIds = Array.isArray(bundle.taskIds) ? bundle.taskIds : [];
    const persistent = (linuxHost || !!localTicket) && Number.isSafeInteger(bundle.storageRevision);
    panel.pages = pages;
    const finish = ok => {
      clearTimeout(timer);
      if (!ok) panel.stopDevices?.();
      if (ok) panel.cancel = () => { panel.stopDevices?.(); channel.port1.close(); };
      else { channel.port1.close(); panel.cancel = null; }
      if (ok) resolve();
      else { frame.remove(); reject(Error('SPACE_UNAVAILABLE')); }
    };
    const timer = setTimeout(() => finish(false), 15000);
    panel.cancel = () => finish(false);
    panel.replaceChildren(frame);
    if (pages.length > 1) {
      const back = node('button','space-page-back','← ' + tr('返回'));
      back.onclick = () => channel.port1.postMessage({type:'back'});
      panel.prepend(back);
    }
    if (persistent) spaceBridge(panel, space, bundle, channel.port1);
    const bridge = channel.port1.onmessage;
    let navigating = false;
    const active = () => frame.isConnected && spacePanels.get(space.id) === panel &&
      selectedSpace === space.id && $('spacesDialog').open;
    const devices = installSpaceDevices(panel,space,channel.port1,()=>active() && !navigating);
    channel.port1.onmessage = async event => {
      const data = event.data;
      if (data === 'loaded' || data === 'failed') return finish(data === 'loaded');
      if (persistent && ['storage','context'].includes(data?.type)) return bridge(event);
      if (!persistent && data?.type === 'temporaryChange') {
        panel.unsaved = () => true;
        panel.flush = async () => confirm(tr('未保存的修改将丢失，继续吗？'));
        return;
      }
      if (data?.type === 'refresh') {
        if (active() && !navigating && !document.hidden) {
          const latest = spaceItems.find(item=>item.id === space.id);
          if (latest) void showSpace(latest,'reload',data.session);
        }
        return;
      }
      if (['media','stopMedia','pickFiles'].includes(data?.type)) return devices(data);
      if (data?.type === 'network' || data?.type === 'location' || data?.type === 'embed') {
        const valid = () => active() && !navigating && !document.hidden;
        const result = await spaceRead(panel,space,data,valid).catch(()=>({error:2}));
        channel.port1.postMessage({type:'readResult',id:data.id,result});
        return;
      }
      if (!active() || navigating) return;
      try {
        if (['external','download','copy','task'].includes(data.type)) {
          const key = data.type === 'task' ? 'task:' + data.taskId : data.type;
          const detail = key === 'external' ? new URL(data.url).host : key === 'download' ? data.name : '';
          const valid = () => active() && !navigating && !document.hidden;
          if (!valid() || !await spaceAccess(panel,space,key,detail,valid) || !valid()) {
            if (data.type === 'copy') channel.port1.postMessage({type:'copied',id:data.id,ok:false});
            return;
          }
          if (data.type === 'task' && persistent) return bridge(event);
        }
        if (data.type === 'external') spaceLink(panel, data.url);
        if (data.type === 'unavailable') error(tr('无法打开这个链接'));
        if (data.type === 'download') spaceDownload(data);
        if (data.type === 'copy') {
          const ok = typeof data.text === 'string' && data.text.length <= 1048576 &&
            await copyPlainText(data.text, $('spacesDialog'));
          channel.port1.postMessage({type:'copied',id:data.id,ok});
          if (active()) showToast(ok ? tr('已复制') : tr('复制失败'), tr('关闭'));
        }
        if (data.type === 'navigate' || data.type === 'back') {
          const next = data.type === 'back' ? pages.slice(0,-1) : [...pages.slice(-49),data.page];
          if (!next.length) return;
          const url = new URL(next.at(-1));
          if (url.origin !== 'https://space.invalid' ||
              !bundle.files.some(f => f.mime === 'text/html' && f.path === decodeURIComponent(url.pathname.slice(1))))
            return error(tr('无法打开这个链接'));
          navigating = true;
          if (persistent && !await panel.flush()) return;
          if (!active()) return;
          if (!persistent) bundle.storage = data.storage;
          panel.cancel?.();
          await mountSpace(panel, space, bundle, next, data.session);
        }
      } catch { error(tr('无法打开这个链接')); }
      finally { navigating = false; }
    };
    frame.onload = () => {
      frame.onload = () => panel.stopDevices?.();
      const admin = persistent && !$('linuxManage').hidden;
      const sdk = {spaceId:space.id, persistent, context:admin, tasks:admin ? panel.taskIds : [],
        location:!!(window.isSecureContext && navigator.geolocation),
        media:!!(window.isSecureContext && navigator.mediaDevices?.getUserMedia)};
      frame.contentWindow.postMessage({files:bundle.files, storage:bundle.storage, page:pages.at(-1), session, sdk}, '*', [channel.port2]);
    };
    frame.src = '/space-frame';
    if (!persistent && bundle.storage !== undefined) panel.append(node('small', 'space-warning', linuxHost ? tr('此空间的交互数据仅在当前标签内有效，刷新后重置。') : bundle.storage === null
      ? tr('未能读取 Mac 保存的内容。可切换到只读预览。')
      : tr('来自 Mac 的副本，修改仅在当前标签内有效，刷新后重置。')));
    if (bundle.incomplete) panel.append(node('small', 'space-warning', tr('部分资源不可用')));
  });
}

// Seen counts as seen: record the fingerprint like the Mac, clearing the badge.
// A failure doesn't disturb the view; retried next time.
async function markSpaceSeen(space) {
  if (localTicket) return api('query',{method:'touch_space',spaceId:space.id}).catch(()=>{});
  try {
    const result = await api('query', { method: 'touch_space', spaceId: space.id });
    if (!result?.ok) return;
    space.updated = false;
    paintSpaces();
    // An earlier list_spaces response may land and restore the old badge state;
    // ask again so the badge cannot pop back via a race.
    void loadSpaceList();
  } catch { /* try again next time */ }
}

async function showSpace(space, mode = 'open', session = []) {
  openPanel('spacesDialog');
  selectedSpace = space.id;
  const previous = spacePanels.get(space.id);
  if (previous && (mode !== 'open' || linuxHost && !previous.preview && previous.fingerprint !== space.fingerprint)) {
    if (previous.flush && !await previous.flush()) { paintSpaces(); return; }
    if (spacePanels.get(space.id) !== previous || selectedSpace !== space.id) return;
    discardSpace(space.id);
  }
  if (spacePanels.has(space.id)) { paintSpaces(); return; }
  const panel = node('div', 'space-panel');
  panel.fingerprint = space.fingerprint;
  panel.updatedAt = space.updatedAt;
  panel.preview = mode === 'preview';
  if (!spacePanels.size) $('spacePage').replaceChildren();
  $('spacePage').append(panel);
  spacePanels.set(space.id, panel);
  const currentPanel = () => spacePanels.get(space.id) === panel;
  paintSpaces();
  panel.append(node('p', 'empty', tr('加载中…')));
  if (mode !== 'preview') {
    try {
      const bundle = await api('query', { method:'space_bundle', spaceId:space.id }, 45000);
      if (!currentPanel()) return;
      if (bundle.files?.length) {
        let pages = mode === 'reload' ? previous?.pages : null;
        if (pages && !pages.every(raw=>bundle.files.some(file=>file.mime === 'text/html' &&
            file.path === decodeURIComponent(new URL(raw).pathname.slice(1))))) pages = null;
        await mountSpace(panel, space, bundle, pages, session);
        if (currentPanel()) await markSpaceSeen(space);
        return;
      }
    } catch { /* Retain the read-only preview for unsupported dashboards. */ }
  }
  if (!currentPanel()) return;
  panel.preview = true;
  panel.classList.add('read-only');
  paintSpaces();
  try {
    const result = await api('query', { method: 'preview_space', spaceId: space.id });
    if (!currentPanel()) return;
    panel.replaceChildren(node('h2', '', space.title));
    if (mode !== 'preview') panel.append(node('small','space-warning',tr('交互页面暂时无法加载，已切换到只读预览。')));
    if (result.snapshot) {
      const image = node('img', 'space-shot');
      image.alt = space.title;
      image.src = 'data:image/jpeg;base64,' + result.snapshot;
      image.onclick = () => viewer(image.src);
      panel.append(node('small', '', tr('Mac 当前画面 · 只读')), image);
    }
    const article = node('article', 'space-static');
    staticSpace(result.content, article);
    if (result.tooLarge && !result.snapshot) {
      panel.append(node('small', '', linuxHost ? tr('空间暂时无法预览') : tr('页面过大，请先在 Mac 上打开此空间，再刷新查看快照。')));
    } else if (!result.snapshot || article.textContent.trim()) {
      panel.append(node('small', '', linuxHost ? tr('静态预览，不运行脚本。') : tr('静态预览，不运行脚本。动态内容请先在 Mac 上打开，再刷新。')));
      if (article.textContent.trim()) panel.append(article);
    }
    panel.scrollTop = 0;
    await markSpaceSeen(space);
  } catch {
    if (!currentPanel()) return;
    const retry = node('button','space-retry',tr('重试'));
    retry.onclick = () => showSpace(space,'reload');
    panel.replaceChildren(node('p','',tr('空间暂时无法预览')),retry);
  }
}
async function openSpaces() {
  openPanel('spacesDialog');
  if (!selectedSpace) $('spacePage').textContent = tr('加载中…');
  await loadSpaceList();
}
function stopSpaceDevices() {
  for (const panel of spacePanels.values()) panel.stopDevices?.();
}
$('closeSpaces').onclick = returnToChat;
$('spacesDialog').addEventListener('close', () => {
  if ($('spacesDialog').open) return;
  $('spacesDialog').querySelector('#viewer')?.remove();
  paintSpaces();
});
$('mobileSpaces').onclick = openSpaces;
$('refreshSpaces').onclick = () => {
  const active = spaceItems.find(s => s.id === selectedSpace);
  if (active) void showSpace(active, 'reload');
  void loadSpaceList();
};
$('spaceFallback').onclick = () => {
  const active = spaceItems.find(s => s.id === selectedSpace);
  if (active) void showSpace(active, spacePanels.get(active.id)?.preview ? 'reload' : 'preview');
};
document.addEventListener?.('keydown', event => {
  if (event.key === 'Escape' && !document.querySelector('dialog:modal')) returnToChat();
});

let recognition = null, consented = false;
const Speech = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
function endDictation(abort = false) {
  const active = recognition;
  recognition = null;
  $('voice').setAttribute('aria-pressed', 'false');
  $('voice').setAttribute('aria-label', tr('语音输入'));
  $('voiceNote').hidden = true;
  if (abort) active?.abort();
}
$('voice').hidden = !Speech || globalThis.isSecureContext !== true;
$('voice').onclick = () => {
  if (recognition) { recognition.stop(); return; }
  if (!Speech || !current) return;
  if (!consented && !confirm(tr('使用浏览器语音识别，音频可能发送至浏览器的识别服务。转写后由你确认发送。'))) return;
  consented = true;
  const field = $('message'), session = current;
  const original = field.value, start = field.selectionStart, end = field.selectionEnd;
  try {
    const active = recognition = new Speech();
    active.lang = uiLocale === 'zh-Hans' ? 'zh-CN' : uiLocale === 'zh-Hant' ? 'zh-TW' : uiLocale;
    active.interimResults = true;
    active.onresult = event => {
      if (recognition !== active || session !== current || field.value !== original) return;
      const results = Array.from(event.results);
      const words = results.map(r => r[0].transcript).join('');
      $('voiceNote').textContent = words;
      if (!results.every(r => r.isFinal)) return;
      field.setRangeText(words, start, end, 'end');
      grow(); field.focus();
      endDictation(true);
    };
    active.onerror = () => {
      if (recognition !== active) return;
      endDictation(); error(tr('语音暂时不可用，请检查系统权限。'));
    };
    active.onend = () => { if (recognition === active) endDictation(); };
    active.start();
    $('voiceNote').textContent = tr('正在听');
    $('voiceNote').hidden = false;
    $('voice').setAttribute('aria-pressed', 'true');
    $('voice').setAttribute('aria-label', tr('结束语音输入'));
  } catch { endDictation(); error(tr('麦克风未能启动，请检查输入设备后重试。')); }
};
$('message').addEventListener('input', () => { if (recognition) endDictation(true); });
document.addEventListener?.('visibilitychange', () => { if (document.hidden) endDictation(true); });

$('sessionSearch')?.addEventListener('input', () => searchSessions());
async function newChat() {
  returnToChat();
  if (!canSwitch()) return;
  if ($('sessionSearch').value) { $('sessionSearch').value = ''; searchSessions(); }
  creating = true;
  $('mobileNewChat').disabled = $('newChat').disabled = true;
  try {
    const { id } = await api('query', { method: 'new_session' });
    if (!id) throw Error(tr('会话列表更新失败'));
    switchTo(id);
    await sessions(id);
    $('message').focus();
  } catch (e) { error(e.message); }
  finally {
    creating = false;
    $('mobileNewChat').disabled = $('newChat').disabled = false;
    paintSend();
    paintQueued();
  }
}
$('mobileNewChat')?.addEventListener('click', newChat);
$('newChat')?.addEventListener('click', newChat);
$('searchToggle')?.addEventListener('click', () => {
  if ($('sessionHost').hidden) $('foldSessions').click();
  const label = $('sidebar')?.querySelector('.side-search');
  if (!label) return;
  label.hidden = !label.hidden;
  if (!label.hidden) $('sessionSearch')?.focus();
  else { $('sessionSearch').value = ''; searchSessions(); }
});

// The row above the composer: whatever the web can do is offered; the rest is left out.
function actionButton(label, action, feedback) {
  const button = node('button', '', label);
  button.type = 'button';
  button.onclick = async () => {
    button.disabled = true;
    feedback.textContent = '';
    try { await action(); }
    catch (e) { feedback.textContent = e.message; }
    finally { button.disabled = false; }
  };
  return button;
}
function localTime(value) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString(uiLocale) : '';
}

let memoryVersion = 0, memoryTimer;
async function openMemory() {
  $('memoryDialog').showModal();
  $('memorySearch').value = '';
  await loadMemory();
}
$('memorySearch').addEventListener('input', () => {
  ++memoryVersion;
  clearTimeout(memoryTimer);
  memoryTimer = setTimeout(loadMemory, 220);
});
$('refreshMemory').onclick = () => loadMemory();
async function loadMemory() {
  const version = ++memoryVersion, list = $('memoryList');
  const query = $('memorySearch').value.trim();
  list.replaceChildren(node('p', 'empty', tr('正在搜索…')));
  try {
    const result = await api('query', { method: 'list_memories', query });
    if (version !== memoryVersion) return;
    if (!Array.isArray(result.items)) throw Error('MEMORY_UNAVAILABLE');
    list.replaceChildren();
    if (!result.items.length) list.append(node('p', 'empty', query ? tr('没有找到记忆。你可以说「记住……」。') : tr('还没有记住的事情。')));
    for (const item of result.items) {
      if (!item.id || !Number.isInteger(item.revision)) list.append(node('p', '', item.text));
      else list.append(memoryCard(item));
    }
  } catch {
    if (version === memoryVersion) list.replaceChildren(node('p', 'empty', tr('记忆暂时没读到，请重试。')));
  }
}
function memoryCard(item) {
  const card = node('article', 'record'), actions = node('div', 'record-actions');
  const feedback = node('div', 'feedback'), detail = node('div', 'record-detail');
  const scope = item.scope === 'global' ? '' : item.scope;
  const identity = { memoryId: item.id, revision: item.revision };
  card.append(node('small', '', [(scope || tr('全局')) + (item.pinned ? tr(' · 已常驻') : ''), localTime(item.updatedAt)].filter(Boolean).join(' · ')),
    node('div', 'record-text', item.text), actions, detail, feedback);
  async function change(action, fields, prompt) {
    if (!confirm(prompt + '\n\n' + item.text)) return;
    await api('query', { method: 'edit_memory', ...identity, action, confirmed: true, ...fields });
    await loadMemory();
  }
  const add = (label, handler) => actions.append(actionButton(label, handler, feedback));
  let detailVersion = 0;
  add(tr('来源'), async () => {
    const version = ++detailVersion;
    const source = await api('query', { method: 'memory_source', ...identity });
    if (version !== detailVersion) return;
    detail.replaceChildren(node('small', '', [tr('记忆来源'), localTime(source.createdAt)].filter(Boolean).join(' · ')),
      node('div', 'record-text', source.available ? source.text : tr('来源不可用')));
  });
  const pin = item.pinned ? tr('取消常驻') : tr('设为常驻');
  add(pin, () => change('pin', { pinned: !item.pinned }, pin));
  add(tr('修改'), () => {
    ++detailVersion;
    const input = node('textarea', ''), project = node('input', '');
    input.value = item.text; input.maxLength = 500; input.rows = 3;
    input.setAttribute('aria-label', tr('修改记忆'));
    project.value = scope || ''; project.maxLength = 120; project.placeholder = tr('留空表示全局');
    project.setAttribute('aria-label', tr('适用项目'));
    const save = actionButton(tr('保存'), () => {
      const text = input.value.trim();
      if (!text) { input.focus(); return; }
      return change('update', { text, scope: project.value.trim() || 'global' }, tr('修改记忆') + '\n' + text);
    }, feedback);
    detail.replaceChildren(input, project, save, actionButton(tr('取消'), () => detail.replaceChildren(), feedback));
    input.focus();
  });
  add(tr('忘记'), () => change('forget', {}, tr('忘记这条记忆？')));
  return card;
}

let taskVersion = 0;
function openTasks() {
  $('tasksDialog').showModal();
  return loadTasks();
}
$('refreshTasks').onclick = () => loadTasks();
async function loadTasks() {
  const version = ++taskVersion, list = $('taskList');
  const active = node('section', ''), finished = node('details', 'past-tasks');
  const heading = node('h3', ''), summary = node('summary', '');
  const more = node('button', '', tr('加载更多')), feedback = node('div', 'feedback');
  const seen = new Set();
  let offset = 0, count = 0;
  active.append(heading); finished.append(summary);
  list.replaceChildren(active, finished, feedback, more);
  async function next() {
    more.disabled = true;
    feedback.textContent = '';
    try {
      const page = await api('query', { method: 'list_tasks', offset });
      if (version !== taskVersion) return;
      for (const item of page.items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const past = ['completed','done','failed','cancelled'].includes(item.status);
        if (!past) count++;
        (past ? finished : active).append(taskCard(item, page.options || []));
      }
      active.hidden = !count;
      heading.textContent = tr('定时任务') + ' · ' + count;
      finished.hidden = count === seen.size;
      summary.textContent = tr('已结束 · {0}', [seen.size - count]);
      if (!count && offset === 0) finished.open = true;
      offset = page.nextOffset;
      more.hidden = offset == null;
      if (!seen.size) feedback.textContent = tr('还没有定时任务。');
    } catch { feedback.textContent = tr('任务列表没取到，稍后再试。'); }
    finally { more.disabled = false; }
  }
  more.onclick = next;
  await next();
}
function taskCard(item, options) {
  const card = node('article', 'record'), feedback = node('div', 'feedback');
  const channel = options.find(o => o.id === item.destination)?.label ||
    ({ local: tr('本机'), wecom: tr('企业微信'), weixin: tr('微信'), feishu: tr('飞书') })[item.channel];
  const title = item.title || item.text || tr('未命名任务');
  const repeat = item.repeatMinutes > 0 && tr('每 {0} 分钟', [item.repeatMinutes]);
  card.append(node('strong', '', title), node('small', '', [
    item.lastRunStatus === 'retrying' && item.status === 'pending' ? tr('正在重试') : tr(taskStatusLabel(item.status)), localTime(item.dueAt), repeat,
    ({ reminder: tr('提醒'), action: tr('执行任务'), codex_notify: tr('协作通知') })[item.kind],
    item.kind === 'reminder' && channel && tr('发到 {0}', [channel]),
    item.runs > 1 ? tr('已运行 {0} 次', [item.runs]) : item.attempts && tr('尝试 {0} 次', [item.attempts]),
    item.deliveryStatus && tr('投递 {0}', [({ queued: tr('已排队'), received: tr('已接收'), failed: tr('失败') })[item.deliveryStatus] || item.deliveryStatus]),
  ].filter(Boolean).join(' · ')));
  if (item.text && item.text !== title) card.append(node('div', 'record-text', item.text));
  if (item.result) card.append(node('p', 'record-text', item.resultTruncated ? tr('{0}…（已截断）', [item.result]) : item.result));
  if (item.nextAttemptAt && item.nextAttemptAt !== item.dueAt) card.append(node('small', '', tr('下次 {0}', [localTime(item.nextAttemptAt)])));
  if (item.deliveryStatus === 'failed') card.append(node('small', 'feedback', tr('没有确认送达')));
  const actions = node('div', 'record-actions');
  async function apply(action, label, fields = {}) {
    if (!confirm(label + '\n\n' + title)) return;
    await api('task', { action, taskId: item.id, confirmed: true, ...fields });
    await loadTasks();
  }
  if (item.history?.length) {
    const history = node('details','task-history');
    const repeated = item.history.filter(r => r.status !== 'retrying').slice(0,2);
    const warning = repeated.length === 2 && repeated.every(r => r.status === 'failed');
    history.append(node('summary','',tr('任务记录 · {0}',[item.history.length]) + (warning ? ' · ' + tr('连续失败') : '')));
    for (const run of item.history) {
      const status = run.status === 'retrying' ? tr('正在重试') : tr(taskStatusLabel(run.status));
      history.append(node('small','',[localTime(run.at),status,run.reason ? tr(run.reason) : run.error, ...(run.issues || []),
        run.delivery === 'failed' && tr('没有确认送达'),
        run.delivery === 'received' && tr('已接收')].filter(Boolean).join(' · ')));
    }
    card.append(history);
  }
  if (linuxHost && item.canTrigger) {
    const label = item.status === 'failed' ? tr('重试') : tr('立即执行');
    actions.append(actionButton(label, () => apply('trigger',label,{runs:item.runs || 0,dueAt:item.dueAt}),feedback));
  }
  if (item.kind === 'reminder' && item.status === 'pending' && item.deliveryStatus !== 'queued' && options.some(o => o.id !== item.destination)) {
    const select = node('select', '');
    select.setAttribute('aria-label', tr('提醒发到哪里'));
    for (const option of options) {
      const entry = node('option', '', option.label);
      entry.value = option.id; select.append(entry);
    }
    select.value = item.destination;
    const save = actionButton(tr('改提醒渠道'), () => apply('channel',
      tr('改提醒渠道') + ' → ' + select.selectedOptions[0].textContent, { destination: select.value }), feedback);
    save.disabled = true;
    select.onchange = () => { save.disabled = !select.value || select.value === item.destination; };
    actions.append(select, save);
  }
  if (['pending','waiting_approval','waiting_environment','needs_verification','budget_exhausted'].includes(item.status)) {
    actions.append(actionButton(tr('停止任务'), () => apply('cancel', tr('停止任务')), feedback));
  }
  card.append(actions, feedback);
  return card;
}
function taskStatusLabel(status) {
  return ({ running: '进行中', pending: '等待中', done: '已完成', completed: '已完成', failed: '失败', waiting_approval: '等待批准', waiting_environment: '等待环境', needs_verification: '待核对', budget_exhausted: '预算用尽', cancelled: '已取消' })[status] || status || '';
}
for (const chip of $('quickActions')?.querySelectorAll('.chip[data-action]') || []) {
  chip.onclick = () => {
    if (chip.dataset.action === 'abilities') $('abilitiesButton')?.click();
    else if (chip.dataset.action === 'memory') openMemory();
    else if (chip.dataset.action === 'tasks') openTasks();
  };
}
$('closeMemory')?.addEventListener('click', () => $('memoryDialog')?.close());
$('closeTasks')?.addEventListener('click', () => $('tasksDialog')?.close());
$('planStrip')?.addEventListener('click', openPlan);
$('closePlan')?.addEventListener('click', () => $('planDialog')?.close());

// Safari does not support <use> to an external svg (all blank). At startup the sprite is
// fetched into this document and external refs become in-document refs.
async function loadIcons() {
  try {
    const response = await fetch('/icons.svg');
    if (!response.ok) return;
    const text = await response.text();
    const holder = document.createElement('div');
    holder.id = 'pupu-icons';
    holder.hidden = true;
    holder.innerHTML = text;
    document.body.prepend(holder);
    for (const use of document.querySelectorAll('use[href^="/icons.svg#"]')) {
      use.setAttribute('href', use.getAttribute('href').replace('/icons.svg', ''));
    }
  } catch (_) {
    // Missing icons don't break usage.
  }
}
// The Mac hub is loopback-only. Never guess a phone's localhost or follow an arbitrary URL.
function hubTarget(value) {
  try {
    const target = new URL(value);
    return target.protocol === 'http:' && ['127.0.0.1','localhost'].includes(target.hostname) &&
      !target.username && !target.password && target.pathname === '/hub' && !target.search && !target.hash
      ? target.href : null;
  } catch { return null; }
}
function initAgentName() {
  let name = '';
  try {
    const fromUrl = new URLSearchParams(location.search).get('name');
    if (fromUrl !== null) {
      name = fromUrl.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
      if (name) localStorage.setItem('pupu.agentName', name);
      else localStorage.removeItem('pupu.agentName');
    } else {
      name = (localStorage.getItem('pupu.agentName') || '').trim().slice(0, 40);
    }
  } catch {}
  const label = $('agentName');
  if (!label) return;
  label.textContent = name;
  label.title = name;
  label.hidden = !name;
}
function initHubBack() {
  let target = hubTarget(new URLSearchParams(location.search).get('hub'));
  try {
    if (target) localStorage.setItem('pupu.hub', target);
    else target = hubTarget(localStorage.getItem('pupu.hub'));
  } catch {}
  if (!target) return;
  for (const id of ['hubBack', 'hubBackSide']) {
    $(id).hidden = false;
    $(id).onclick = () => { location.href = target; };
  }
}

// The page loads the sprite; icon buttons write refs once it is ready.
const iconsReady = loadIcons();
// BROWSER_BOOTSTRAP
  window.addEventListener('beforeunload', event => {
    if (![...spacePanels.values()].some(panel => panel.unsaved?.())) return;
    event.preventDefault();
    event.returnValue = true;
  });
window.addEventListener('pagehide',stopSpaceDevices);
document.addEventListener('visibilitychange',()=>{ if (document.hidden) stopSpaceDevices(); });
window.addEventListener('storage',e=>{
  if (e.key === null || e.key === accessKey(selectedSpace)) stopSpaceDevices();
});

if (linuxHost) {
  $('folderPath').placeholder = 'project-name';
  $('folderForm').onsubmit = event => {
    event.preventDefault();
    const path = $('folderPath').value.trim();
    if (path && confirm(tr('添加授权') + '？\n' + path + '\n' + tr('授权后，所有连接均可读写此目录。'))) void workspaceAccess('add', {path});
  };
  $('folderForm').hidden = true;
  $('folderForm').nextElementSibling.hidden = true;
}
if (location.pathname === '/local-space') {
  const ticket = location.hash.slice(1);
  location.replace('#');
  $('closeSpaces').hidden = true;
  $('pairHeader').hidden = $('pair').hidden = true;
  void loadLanguage().then(async () => {
    const opened = await api('local-space', {method:'open',ticket});
    localTicket = opened.ticket;
    spaceItems = [opened.item];
    document.title = opened.item.title;
    await showSpace(opened.item);
  }).catch(() => error(tr('空间暂时无法预览')));
} else {
  initHubBack();
  initAgentName();
  initQuoteSelection();
  void loadLanguage().then(() => { automaticPolling = true; void poll(); }).catch(e => error(e.message));
  window.addEventListener('languagechange', () => { void loadLanguage().then(() => { return poll(); }).catch(e => error(e.message)); });
}
