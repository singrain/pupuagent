'use strict';
function resolveUILocale(raw) {
  const tag = String(raw || 'en').replaceAll('_', '-').toLowerCase();
  const language = tag.split('-')[0];
  if (language === 'zh' && tag.split('-').includes('hans')) return 'zh-Hans';
  if (language === 'zh') return tag.split('-').includes('hant') || tag.split('-').some(x => ['tw', 'hk', 'mo'].includes(x)) ? 'zh-Hant' : 'zh-Hans';
  return ['en', 'es', 'pt', 'ja', 'ko'].includes(language) ? language : 'en';
}
let uiLocale = typeof navigator === 'object' ? resolveUILocale(navigator.languages?.[0] || navigator.language) : 'zh-Hans';
let localeMessages = {};
function tr(source, args = []) {
  const template = uiLocale === 'zh-Hans' ? source : localeMessages[source]?.[uiLocale] || localeMessages[source]?.en || source;
  return template.replace(/\{(\d+)\}/g, (whole, index) => index < args.length ? String(args[index] ?? '') : whole);
}
async function loadLanguage() {
  uiLocale = resolveUILocale(navigator.languages?.[0] || navigator.language);
  const response = await fetch('/localization.json', { credentials: 'same-origin' });
  if (!response.ok) throw Error('Could not load language resources. Please reload.');
  localeMessages = await response.json();
  document.documentElement.lang = uiLocale;
  document.querySelectorAll('[data-l10n]').forEach(el => { el.textContent = tr(el.dataset.l10n); });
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
let permissionsFromAbilities = false, foldersFromAbilities = false;
let csrf = '', cursor = 0, runId = null, ownRunId = null, current = null, streaming = null, refreshNeeded = false, polling = false, lastAutoRefresh = 0, sessionRevision = null, viewGeneration = 0, lastScheduled = [];
let errorAt = 0;
function error(message) {
  if (message) errorAt = Date.now();
  $('error').textContent = message;
}
const errors = {
  SESSION_ACTIVE: tr('请先在 Mac 上切换到其他会话'),
  SESSION_BUSY: tr('请等待当前任务完成再修改会话'),
  SESSION_NOT_FOUND: tr('来源对话已删除或不可用'),
  PROJECT_ROOT_INVALID: tr('文件夹授权已取消或路径变化。'),
  MEMORY_UNAVAILABLE: tr("记忆暂时没读到，请重试。"),
  STEER_REJECTED: tr("引导没成功（{0}），这条还在排队", ['Pupu']), ABILITY_BUSY: tr("Pupu 正在做任务，完成后再调整开关。"), ABILITY_STATE_CHANGED: tr("另一端修改了能力，请刷新后再试。"), ABILITY_CONFIRM_REQUIRED: tr("请确认关闭影响后重试。"), PAIR_CODE_INVALID: tr("配对码已过期或不正确，请在 Mac 生成新码。"), PAIR_RATE_LIMIT: tr("尝试次数过多，请 10 分钟后再试。"), PUPU_BUSY_OR_UNAVAILABLE: tr("Pupu 正在忙，或 Mac 尚未连接模型。稍等后再发送，文字还在输入框里。"),
  PUPU_BUSY_TURN: tr("这一轮还没结束。按回车排队，或等它收尾再插话。"),
  PUPU_BUSY_ATTACHMENT: tr("带图的消息不能插话，只能排队或等这一轮结束。"),
  PUPU_UNAVAILABLE: tr("Pupu 现在接不了新消息：模型未就绪，或上一轮还在收尾。"), APPROVAL_EXPIRED: tr("这次确认已结束，没有继续执行。"), REQUEST_FAILED: tr("请求未完成，请先刷新核对结果，勿重复执行。"), ATTACHMENT_INVALID: tr("这几张图发不了，换一张或减少数量再试。"), ATTACHMENT_TOO_LARGE: tr("图太大，发不出去。一次最多 5 张、合计 20MB。") };
async function api(path, body, timeout) {
  const limit = AbortSignal.timeout(timeout ?? 20000);
  const response = await fetch(`/api/${path}`, { credentials: 'same-origin', signal: limit, ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pupu-CSRF': csrf }, body: JSON.stringify({ ...body, locale: uiLocale }) }) });
  const value = await response.json();
  if (!response.ok) { if (response.status === 401) { document.querySelectorAll?.('dialog[open]').forEach(d => d.close()); $('pair').hidden = false; $('chat').hidden = true; if ($('sidebar')) $('sidebar').hidden = true; $('abilitiesButton').hidden = $('foldersButton').hidden = $('permissionsButton').hidden = true; permissionsFromAbilities = foldersFromAbilities = false; $('permissions').close(); $('permissionList').replaceChildren(); $('abilities').close(); $('abilityList').replaceChildren(); } throw Error(`${tr(errors[value.error] || value.error || '暂时没连上 Mac。')}${value.error && errors[value.error] ? ` (${value.error})` : ''}`); }
  return value;
}
function inline(parent, source) {
  for (const piece of source.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)) {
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
function render(el, text) {
  el.dataset.raw = text; el.replaceChildren();
  const parts = text.split(/```[^\n]*\n([\s\S]*?)```/g);
  for (let index = 0; index < parts.length; index++) {
    if (index % 2) {
      // 代码块：右上角一个复制按钮，悬停才出现，触屏上一直显示。
      const wrap = document.createElement('div');
      wrap.className = 'code-block';
      const pre = document.createElement('pre');
      pre.textContent = parts[index];
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'code-copy';
      copy.setAttribute('aria-label', tr('复制代码'));
      copy.textContent = tr('复制');
      copy.onclick = async () => {
        const code = parts[index];
        let done = false;
        try { await navigator.clipboard.writeText(code); done = true; } catch (_) {}
        // 老浏览器或非安全上下文下剪贴板接口会被拒，退回选区复制。
        if (!done) {
          const area = document.createElement('textarea');
          area.value = code; area.style.position = 'fixed'; area.style.opacity = '0';
          document.body.append(area); area.select();
          try { done = document.execCommand('copy'); } catch (_) { done = false; }
          area.remove();
        }
        copy.textContent = done ? tr('已复制') : tr('复制失败');
        setTimeout(() => { copy.textContent = tr('复制'); }, 1600);
      };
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
      const block = document.createElement(/^#{1,6} /.test(line) ? 'strong' : 'div');
      inline(block, line.replace(/^#{1,6} /, ''));
      if (!line) block.append(document.createElement('br'));
      el.append(block);
    }
  }
}
function bubble(role, text, message, sessionId, pane = $('messages')) { const el = document.createElement('div'); const stick = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 100; el.className = `bubble ${role}`; if (role === 'assistant') { const who = document.createElement('span'); who.className = 'who'; who.textContent = 'Pupu'; el.append(who); } if (role === 'user' && message?.mode) { const tag = document.createElement('span'); tag.className = 'mode-tag'; tag.textContent = `#${tr(message.mode === 'think' ? '三思' : '计划')}`; el.append(tag); } if (role === 'assistant') render(el, text); else if (text) { const body = document.createElement('span'); body.className = 'bubble-text'; body.textContent = text; el.append(body); } for (const image of message?.images || []) el.append(picture(sessionId, message, image)); if (message?.react?.emoji) { const tag = document.createElement('span'); tag.className = 'reaction'; tag.textContent = String(message.react.emoji); el.append(tag); } if (message?.choice?.options?.length) el.append(choices(message, pane !== $('messages'))); pane.append(el); if (stick) pane.scrollTop = pane.scrollHeight; return el; }

// 选项卡片。Mac 上点一下就发一句话，手机上做同一件事：把选项原话送出去，
// 而不是另造一套只有手机认识的协议。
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
// 只有最后一张卡片能点：前面那些已经过去了，再点一下等于把旧问题重新问一遍。
function settleChoices() {
  const cards = [...$('messages').querySelectorAll('.choices')];
  for (const card of cards) {
    const last = card === cards.at(-1);
    for (const button of card.querySelectorAll('button')) button.disabled = !last || !!runId;
  }
}
function pick(button, label) {
  if (!label) return;
  const box = button.closest('.choices');
  for (const each of box?.querySelectorAll('button') || []) each.disabled = true;
  $('message').value = label;
  $('composer').requestSubmit();
}
// 刚发出去的那张在本地就能看到（对象 URL），不必等 Mac 把文件写完再回来取。
// 图不进消息列表，只在这里按「会话 + 消息 + 第几张」去取。取值在浏览器里做：
// 图和文字分开抵达，一张图没读到不该把整条消息变成错误；点一下就能放大看。
function picture(sessionId, message, image) {
  const frame = document.createElement('button'); frame.type = 'button'; frame.className = 'message-image';
  const img = document.createElement('img'); img.loading = 'lazy'; img.decoding = 'async'; img.alt = tr('图片');
  // 刚发出去的那张先在本地显示（手机自己有对象 URL），别等 Mac 回来才看得见。
  const source = image.url || `api/image?sessionId=${encodeURIComponent(sessionId)}&messageId=${encodeURIComponent(message.id)}&index=${image.index}`;
  const load = source => { img.onerror = () => fail(); img.onload = () => { frame.classList.remove('broken'); frame.append(img); }; img.src = source; };
  // 一次没读到不该变成永久失败：点一下重取（带个参数绕开失败缓存）。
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
  layer.onclick = () => layer.remove(); ($('previewDialog').open ? $('previewDialog') : document.body).append(layer);
}
async function history(older = false, force = false, follow = false) {
  if (!current || (runId && !force)) return;
  const selected = current;
  // Every read supersedes the previous one, and so does anything that takes over the pane (a
  // send, a switch). A response that comes back after that is stale: rendering it would wipe the
  // message the phone just sent. Dropped renders only; nothing is re-sent or undone here.
  const generation = ++viewGeneration;
  const data = await api('query', { method: 'open_session', sessionId: selected, ...(older ? { before: earlierBefore } : {}) });
  if (generation !== viewGeneration || selected !== current || (runId && !force) || streaming || sending) return;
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
  if (!older) void markVisible();
}
let sessionItems = [];
// 侧栏每一行和客户端一样：左边一个类型图标，右边标题加一行小字说它是什么。
// 与客户端 sessionSymbol 同一套规则：项目用自己的图标，任务用时钟，
// 企微用渠道标志，其余是聊天气泡。
const PROJECT_ICONS = ['code', 'gamepad', 'doc', 'chart', 'brush', 'cube', 'terminal', 'globe', 'monitor', 'spark', 'chat', 'folder'];
function sessionIcon(item) {
  const icon = item?.project?.icon;
  const name = item?.kind === 'task' ? 'i-clock'
    : item?.kind === 'project' ? `i-${PROJECT_ICONS.includes(icon) ? icon : 'folder'}`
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
      if (hit || runId || sending || !available) return preview(item, hit?.messageId);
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
  $('previewOpen').hidden = !!runId || sending || !available || current === item.id;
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
function canSwitch() {
  if (!runId && !sending && !creating) return true;
  error(tr('先等待当前任务完成，再切换对话。'));
  return false;
}
async function selectSession(id) {
  if (!id || id === current || !canSwitch()) return;
  ++listVersion;
  switchTo(id);
  renderSessionList();
  await history().catch(e => error(e.message));
}
let lastList = 0, lastCatalog, reading = false;
async function sessions(preferred, background = false) {
  const version = ++listVersion;
  const list = await api('query', { method: 'list_sessions' });
  if (version !== listVersion) return;
  lastList = Date.now();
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
document.addEventListener?.('visibilitychange', () => { lastList = 0; void poll(); });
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
async function poll() {
  queueMicrotask(() => { try { settleChoices(); } catch {} });
  if (polling) return; polling = true;
  try {
    const beforeSend = deliveryVersion, viewed = current;
    const state = await api(`state?after=${cursor}${current ? `&session=${encodeURIComponent(current)}` : ''}`); csrf = state.csrf; lastScheduled = state.scheduledTasks || []; scheduledTasks(lastScheduled);
    const wasPaired = $('chat').hidden; $('pair').hidden = true; $('chat').hidden = false; $('abilitiesButton').hidden = $('foldersButton').hidden = $('permissionsButton').hidden = false;
    $('connection').textContent = tr("已连接你的 Mac");
    if ($('sideConnection')) $('sideConnection').textContent = tr("已连接你的 Mac");
    if ($('sidebar')) $('sidebar').hidden = false; if (Date.now() - errorAt > 6000) error('');
    if (current && state.session?.id === current) {
      const plan = state.session.plan;
      renderPlan(plan && plan.sessionId === current ? plan : null);
    }
    // A poll started before admission must not release a newer send.
    if (beforeSend === deliveryVersion && !sending) {
      const previousRun = runId, wasAvailable = available;
      available = state.available;
      runId = state.active[0] || null;
      $('stop').hidden = !runId;
      $('send').disabled = creating || (!available && !runId);
      reconcile(state.receipts);
      if (previousRun !== runId || wasAvailable !== available) paintQueued();
      if (!runId) {
        ownRunId = null;
        if (guidance.length) { guidance.length = 0; paintGuidance(); }
        if (available) void flushQueued();
      }
    }
    approvals(state.approvals);
    roots = state.folders;
    $('folderList').replaceChildren(...state.folders.map(path => { const p = document.createElement('p'); p.textContent = path; return p; }));
    const stick = atBottom();
    for (const event of state.events) {
      if (viewed !== current || (event.sessionId && event.sessionId !== current)) continue;
      if (event.delta) { if (!streaming) streaming = bubble('assistant', ''); render(streaming, (streaming.dataset.raw || '') + event.delta); }
      if (event.assistantMessage) { if (streaming) render(streaming, event.assistantMessage); else bubble('assistant', event.assistantMessage); streaming = null; }
      if (event.ended) { if (event.error) error(tr("这次请求未完成，请刷新核对进度。")); streaming = null; refreshNeeded = true; }
    }
    if (stick && state.events.length) $('messages').scrollTop = $('messages').scrollHeight;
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
  } catch(e) { $('connection').textContent = tr("等待重新连接"); if (!$('chat').hidden) error(tr("暂时没连上 Mac。连接恢复后会同步进度，不会自动重发任务。")); }
  finally { polling = false; }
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
$('refresh').onclick = () => sessions().catch(e => error(e.message));
// 手机上选图：先存本地预览，发的时候再缩。照片动辄 4–8MB，直接传既慢又容易被上限拦住，
// 而手机上根本不需要那么大：长边 2048 够看清细节，也比 Mac 那边 8192 像素的上限安全得多。
let staged = [];
function renderStaged() {
  $('pictures').replaceChildren();
  $('pictures').hidden = !staged.length;
  staged.forEach((item, index) => {
    const chip = document.createElement('figure'); chip.className = 'staged';
    const img = document.createElement('img'); img.src = item.url; img.alt = tr('图片');
    const drop = document.createElement('button'); drop.type = 'button'; drop.textContent = '✕'; drop.setAttribute('aria-label', tr("移除这张图"));
    drop.onclick = () => { URL.revokeObjectURL(item.url); staged.splice(index, 1); renderStaged(); };
    chip.append(img, drop); $('pictures').append(chip);
  });
}
function stage(files) {
  for (const file of files) {
    if (staged.length >= 5) { error(tr("一次最多 5 张图。")); break; }
    if (!file.type.startsWith('image/')) { error(tr("只发得了图片。")); continue; }
    staged.push({ file, url: URL.createObjectURL(file) });
  }
  renderStaged();
}
// 只降尺寸，不换格式：截图保持无损，照片本来就能压。
async function shrink(file) {
  let bitmap;
  // iPhone 相册里的 HEIC 有时会原样递过来，浏览器解不了：说人能看懂的话，不漏原始错误。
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
// 输入框跟着字长高，但不超过六行左右：手机上不要一开始就占掉半屏。
const grow = () => { const el = $('message'); el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 140)}px`; };
// 这一句用什么方式问：一次只挂一个，发出去就摘。和输入框里的 #计划 / #三思 是同一件事。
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

// 这一轮还没结束时按回车：先排着，等它收尾再自动发；⌘/Ctrl+回车才是现在就插进去。
let queued = [];
// 引用：从消息里选一段文字存下来，发送时以 > 块引用跟在前面。
// 和客户端一样，只存指针，每条封顶，重复的不再添。
const quotes = [];
const QUOTE_LIMIT = 1200;
// 插话（引导）待采纳的文字：和排队分开，它已经在那一轮里了，只是还没落成一条消息。
const guidance = [];
let lastComposedAt = 0;
$('message').addEventListener('compositionend', () => { lastComposedAt = Date.now(); });

// 排队中的消息放在输入框上方，和附件一样属于「还没发出去」的东西：
// 不进消息流（那会让它看起来像已经说过的话），最多摆 3 条，多了进弹窗。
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
  // Safari 不认外部 <use>：等 sprite 进来之后改成同文档引用。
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
  text.textContent = job.text || tr("图片");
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
    for (const item of job.pictures) URL.revokeObjectURL(item.url);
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

// 选中消息里的文字时，在选区下方浮一个小「引用」。
// 浏览器自带的选区菜单管不到我们，所以自己算位置。
function initQuoteSelection() {
  const pill = $('quotePill'), pane = $('messages');
  if (!pill || !pane) return;
  const hide = () => { pill.hidden = true; pill.dataset.text = ''; };
  const sync = () => {
    // 触摸设备上长按要选词，浮层会挡住；让系统菜单先走。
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
  // 有排队时提示怎么插话，和客户端同一句话。
  const field = $('message');
  if (field) {
    field.placeholder = queued.length
      ? tr("已排队 {0} 条，⌘回车可当场引导", [queued.length])
      : tr("跟 pupu 说句话…");
  }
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
      return { file, url: URL.createObjectURL(file) };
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
  ++deliveryVersion;
  ++viewGeneration;
  paintQueued();
  try {
    const body = composeWithQuotes(job.text.trim(), job.quotes);
    if (!job.request) {
      const attachments = [];
      for (const item of job.pictures) attachments.push(await shrink(item.file));
      job.request = { requestId: crypto.randomUUID(), sessionId: job.sessionId, message: body,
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
      if (!response.duplicate) bubble('user', body, { images: job.pictures.map((item, index) => ({ index, url: item.url })), mode: job.mode });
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
    ++deliveryVersion;
    $('send').disabled = !available && !runId;
    paintQueued();
  }
}

function submit(steer = false) {
  if (!current || creating || (!runId && !available && !sending)) return;
  const job = snapshot();
  if (!job.text.trim() && !job.pictures.length) return;
  job.text = job.text.trim();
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
function closeFolders() { $('folders').close(); if (foldersFromAbilities) { foldersFromAbilities = false; $('abilities').showModal(); } }
$('foldersButton').onclick = () => { foldersFromAbilities = false; $('closeFolders').textContent = tr("返回对话"); $('folders').showModal(); };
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
async function abilityList() {
  abilityState = await api('abilities', { action: 'list' });
  $('abilityList').replaceChildren();
  const containers = new Map();
  for (const [title, ids] of [[tr("日常陪伴"), ['memory', 'network', 'scheduler']], [tr("电脑与工作"), ['files', 'commands', 'desktop', 'codex']], [tr("更多能力"), []]]) {
    const items = abilityState.items.filter(item => ids.length ? ids.includes(item.id) : !['memory','network','scheduler','files','commands','desktop','codex'].includes(item.id));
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
    if (item.manage === 'permissions') {
      const manage = document.createElement('button'); manage.textContent = tr("管理权限");
      manage.onclick = () => {
        $('abilities').close();
        if (item.id === 'files') { foldersFromAbilities = true; $('closeFolders').textContent = tr("返回能力中心"); $('folders').showModal(); }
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

// 侧栏底部只有「设置」一项，跟客户端一致；三项能力入口放进去。
$('sideSettings')?.addEventListener('click', () => $('settingsDialog')?.showModal());
$('closeSettings')?.addEventListener('click', () => $('settingsDialog')?.close());
for (const [entry, top] of [['settingsAbilities', 'abilitiesButton'], ['settingsFolders', 'foldersButton'], ['settingsPermissions', 'permissionsButton']]) {
  $(entry)?.addEventListener('click', () => { $('settingsDialog')?.close(); $(top)?.click(); });
}
$('sessionSearch')?.addEventListener('input', () => searchSessions());
async function newChat() {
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
    $('send').disabled = !available;
    paintQueued();
  }
}
$('mobileNewChat')?.addEventListener('click', newChat);
$('newChat')?.addEventListener('click', newChat);
$('searchToggle')?.addEventListener('click', () => {
  const label = $('sidebar')?.querySelector('.side-search');
  if (!label) return;
  label.hidden = !label.hidden;
  if (!label.hidden) $('sessionSearch')?.focus();
  else { $('sessionSearch').value = ''; searchSessions(); }
});

// 输入框上方那排入口：能做就在网页里做，做不到的才不摆。
async function openMemory() {
  const dialog = $('memoryDialog'), list = $('memoryList');
  if (!dialog || !list) return;
  dialog.showModal();
  list.replaceChildren();
  try {
    const result = await api('query', { method: 'list_memories', query: '' });
    if (!Array.isArray(result.items)) throw Error('MEMORY_UNAVAILABLE');
    const items = result.items;
    if (!items.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = tr('还没有记住的事情。'); list.append(p); return; }
    for (const item of items) { const p = document.createElement('p'); p.textContent = item.text; list.append(p); }
  } catch (e) {
    list.textContent = tr('记忆暂时没读到，请重试。');
    const retry = document.createElement('button'); retry.textContent = tr('重试');
    retry.onclick = () => { dialog.close(); void openMemory(); };
    list.append(retry);
  }
}
function openTasks() {
  const dialog = $('tasksDialog'), list = $('taskList');
  if (!dialog || !list) return;
  dialog.showModal();
  list.replaceChildren();
  void (async () => {
    try {
      // 实时取全部任务：之前读的是轮询里那份「等你处理」的短名单，
      // 普通的定时提醒根本不在里面，看起来像没接通。
      const result = await api('query', { method: 'list_tasks' });
      const items = result.items || [];
      if (!items.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = tr('还没有定时任务。'); list.append(p); return; }
      for (const item of items) {
        const row = document.createElement('p');
        const when = item.dueAt ? new Date(item.dueAt).toLocaleString(uiLocale === 'zh-Hans' ? 'zh-CN' : uiLocale) : '';
        row.textContent = [item.title || item.text || '', when, tr(taskStatusLabel(item.status))].filter(Boolean).join(' · ');
        list.append(row);
      }
    } catch (e) { list.textContent = e.message; }
  })();
}
function taskStatusLabel(status) {
  return ({ running: '进行中', pending: '等待中', done: '已完成', failed: '失败', waiting_approval: '等待批准', waiting_environment: '等待环境', needs_verification: '待核对', budget_exhausted: '预算用尽', cancelled: '已取消' })[status] || status || '';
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

// Safari 不支持 <use> 指向外部 svg 文件，会整片空白。启动时把 sprite 取回来
// 插进本文档，再把外链换成同文档引用，图标就都有了。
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
    // 图标缺失不影响使用。
  }
}
// 回总控：固定显示，不做判断。有记住的地址就用它，没有就回本机那个。
// 直接打开某台（或者从手机访问）时，按钮可能到不了地方，但至少它一直在。
(function initHubBack() {
  if (typeof location === 'undefined' || typeof localStorage === 'undefined') return;
  const param = new URLSearchParams(location.search).get('hub');
  if (param && /^https?:\/\/[^\s]+$/.test(param)) {
    try { localStorage.setItem('pupu.hub', param); } catch (_) {}
  }
  let target = `http://127.0.0.1:${location.port || 39431}/hub`;
  try { target = localStorage.getItem('pupu.hub') || target; } catch (_) {}
  // 两份入口：窄屏在顶栏，宽屏在侧栏底部（宽屏下整个 header 是隐藏的）。
  for (const id of ['hubBack', 'hubBackSide']) {
    const button = document.getElementById(id);
    if (!button) continue;
    button.hidden = false;
    button.addEventListener('click', () => { location.href = target; });
  }
})();

// sprite 的加载交给页面；图标按钮等它就绪再写引用。
const iconsReady = loadIcons();
// BROWSER_BOOTSTRAP
initQuoteSelection();
void loadLanguage().then(() => { void poll(); setInterval(poll, 1200); }).catch(e => error(e.message));
window.addEventListener('languagechange', () => { void loadLanguage().then(() => { return poll(); }).catch(e => error(e.message)); });
