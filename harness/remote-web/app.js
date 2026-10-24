'use strict';
const $ = id => document.getElementById(id);
let pendingSend; try { pendingSend = JSON.parse(sessionStorage.getItem('pupu-pending-send')); } catch { pendingSend = null; }
let earlierBefore = null;
let csrf = '', cursor = 0, runId = null, ownRunId = null, current = null, streaming = null, refreshNeeded = false, polling = false, lastAutoRefresh = 0, sessionRevision = null, viewGeneration = 0;
function error(message) { $('error').textContent = message; }
const errors = { ABILITY_BUSY: 'Pupu 正在做任务，完成后再调整开关。', ABILITY_STATE_CHANGED: '另一端修改了能力，请刷新后再试。', ABILITY_CONFIRM_REQUIRED: '请确认关闭影响后重试。', PAIR_CODE_INVALID: '配对码已过期或不正确，请在 Mac 生成新码。', PAIR_RATE_LIMIT: '尝试次数过多，请 10 分钟后再试。', PUPU_BUSY_OR_UNAVAILABLE: 'Pupu 正在忙，或 Mac 尚未连接模型。稍等后再发送，文字还在输入框里。', APPROVAL_EXPIRED: '这次确认已结束，没有继续执行。', REQUEST_FAILED: '请求未完成，请先刷新核对结果，勿重复执行。' };
async function api(path, body) {
  const response = await fetch(`/api/${path}`, { credentials: 'same-origin', signal: AbortSignal.timeout(20000), ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pupu-CSRF': csrf }, body: JSON.stringify(body) }) });
  const value = await response.json();
  if (!response.ok) { if (response.status === 401) { $('pair').hidden = false; $('chat').hidden = true; $('abilitiesButton').hidden = $('foldersButton').hidden = $('permissionsButton').hidden = true; $('permissions').close(); $('permissionList').replaceChildren(); $('abilities').close(); $('abilityList').replaceChildren(); } throw Error(errors[value.error] || value.error || '暂时没连上 Mac。'); }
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
    if (index % 2) { const pre = document.createElement('pre'); pre.textContent = parts[index]; el.append(pre); continue; }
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
function bubble(role, text) { const el = document.createElement('div'); const stick = $('messages').scrollHeight - $('messages').scrollTop - $('messages').clientHeight < 100; el.className = `bubble ${role}`; if (role === 'assistant') render(el, text); else el.textContent = text; $('messages').append(el); if (stick) $('messages').scrollTop = $('messages').scrollHeight; return el; }
async function history(older = false, force = false, follow = false) {
  if (!current || (runId && !force)) return;
  const selected = current;
  // Every read supersedes the previous one, and so does anything that takes over the pane (a
  // send, a switch). A response that comes back after that is stale: rendering it would wipe the
  // message the phone just sent. Dropped renders only; nothing is re-sent or undone here.
  const generation = ++viewGeneration;
  const data = await api('query', { method: 'open_session', sessionId: selected, ...(older ? { before: earlierBefore } : {}) });
  if (generation !== viewGeneration || selected !== current || (runId && !force) || streaming || pendingSend) return;
  // An automatic refresh is only useful if the reader is still at the bottom. If they scrolled up
  // while the answer was in flight, the read is dropped whole: no DOM change, no baseline move, so
  // the next poll still sees the change and syncs again once they come back down. Manual refreshes
  // and paging are not gated by this.
  if (follow && $('messages').scrollHeight - $('messages').scrollTop - $('messages').clientHeight >= 100) return;
  // Only a tail read moves the "already seen" baseline. Paging backwards returns the newest
  // revision too, and adopting it would mark a tail message that arrived meanwhile as seen.
  if (!older) sessionRevision = data.revision ?? null;
  const pane = $('messages'), previousHeight = pane.scrollHeight, previousTop = pane.scrollTop;
  pane.querySelector('.load-earlier')?.remove();
  const previous = older ? [...pane.childNodes] : [];
  pane.replaceChildren(); earlierBefore = data.nextBefore ?? null;
  if (earlierBefore !== null) {
    const button = document.createElement('button'); button.className = 'load-earlier'; button.textContent = '加载更早的消息';
    button.onclick = async () => { button.disabled = true; try { await history(true); } catch(e) { error(e.message); button.disabled = false; } }; pane.append(button);
  }
  for (const m of data.messages) bubble(m.role, m.text);
  pane.append(...previous);
  pane.scrollTop = older ? previousTop + pane.scrollHeight - previousHeight : pane.scrollHeight;
}
async function sessions() {
  const list = await api('query', { method: 'list_sessions' });
  $('sessions').replaceChildren();
  for (const item of list.items) { const o = document.createElement('option'); o.value = item.id; o.textContent = `${item.kind === 'task' ? '任务 · ' : ''}${item.title}`; $('sessions').append(o); }
  if (!list.items.some(s => s.id === current)) current = list.activeId || list.items[0]?.id;
  if (current) $('sessions').value = current;
  await history();
}
function approvals(items) {
  const focus = document.activeElement;
  if (focus?.closest('#approvals') && $('approvals').dataset.ids === items.map(i => i.id).join()) return;
  if ($('approvals').dataset.ids === items.map(i => i.id).join()) return;
  $('approvals').dataset.ids = items.map(i => i.id).join(); $('approvals').replaceChildren();
  for (const item of items) {
    const card = document.createElement('article'); card.className = 'approval';
    const title = document.createElement('strong'); title.textContent = item.title;
    const detail = document.createElement('pre'); detail.textContent = item.detail;
    card.append(title, detail);
    if (item.folder) { const scope = document.createElement('p'); scope.className = 'scope'; scope.textContent = `授权范围：${item.folder}`; card.append(scope); }
    if (item.trustScope) { const scope = document.createElement('p'); scope.className = 'scope'; scope.textContent = item.trustScope; card.append(scope); }
    let choice;
    if (item.windows.length) { choice = document.createElement('select'); choice.setAttribute('aria-label', '目标窗口'); for (const w of item.windows) { const o = document.createElement('option'); o.value = w.windowId; o.textContent = `${w.title || '无标题窗口'} · #${w.windowId}${w.description ? ' · ' + w.description : ''}`; choice.append(o); } card.append(choice); }
    const actions = [['取消', false], ['确认这次操作', true]];
    // Only offer the folder-wide answer when the Mac actually sent a folder to trust; the Mac
    // stores it in the same list its own “always allow” uses, so it is revocable there.
    if (item.canTrust) actions.push([item.trustLabel || '始终允许此文件夹', true, true]);
    for (const [label, approved, trust] of actions) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = async () => { for (const btn of card.querySelectorAll('button')) btn.disabled = true; try { await api('approval', { id: item.id, approved, trust: trust === true, windowId: choice ? Number(choice.value) : undefined }); card.remove(); } catch(e) { error(e.message); } };
      card.append(b);
    }
    $('approvals').append(card);
  }
}
async function poll() {
  if (polling) return; polling = true;
  try {
    const state = await api(`state?after=${cursor}${current ? `&session=${encodeURIComponent(current)}` : ''}`); csrf = state.csrf;
    const wasPaired = $('chat').hidden; $('pair').hidden = true; $('chat').hidden = false; $('abilitiesButton').hidden = $('foldersButton').hidden = $('permissionsButton').hidden = false;
    $('connection').textContent = '已连接你的 Mac'; error('');
    if (pendingSend && state.receipts.some(r => r.requestId === pendingSend.requestId)) {
      if ($('message').value.trim() === pendingSend.message) $('message').value = '';
      pendingSend = null; sessionStorage.removeItem('pupu-pending-send'); refreshNeeded = true;
    }
    runId = state.active[0] || null; $('stop').hidden = !runId; $('send').disabled = !state.available || !!runId;
    if (!runId) ownRunId = null;
    approvals(state.approvals);
    $('folderList').replaceChildren(...state.folders.map(path => { const p = document.createElement('p'); p.textContent = path; return p; }));
    const stick = $('messages').scrollHeight - $('messages').scrollTop - $('messages').clientHeight < 100;
    for (const event of state.events) {
      if (event.delta) { if (!streaming) streaming = bubble('assistant', ''); render(streaming, (streaming.dataset.raw || '') + event.delta); }
      if (event.assistantMessage) { if (streaming) render(streaming, event.assistantMessage); else bubble('assistant', event.assistantMessage); streaming = null; }
      if (event.ended) { if (event.error) error('这次请求未完成，请刷新核对进度。'); streaming = null; refreshNeeded = true; }
    }
    if (stick) $('messages').scrollTop = $('messages').scrollHeight;
    cursor = state.cursor;
    // A turn started on the Mac (or by Codex) never reaches this page as a stream: the bridge only
    // forwards runs this phone started. The session revision is durable, so a reply that lands
    // entirely between two polls still shows up on the next one — a busy flag could not, because
    // both polls would read it as false. Never interrupts a reader who scrolled up, never re-sends
    // anything, and leaves the phone's own streaming reply alone.
    const changed = !!(state.session && current && state.session.id === current && state.session.revision && state.session.revision !== sessionRevision);
    if (wasPaired) await sessions();
    else if (changed && stick && !streaming && !(runId && runId === ownRunId) && Date.now() - lastAutoRefresh > 1000) { lastAutoRefresh = Date.now(); await history(false, true, true); }
    else if ((refreshNeeded || state.gap) && stick && !runId) { refreshNeeded = false; await history(); }
  } catch(e) { $('connection').textContent = '等待重新连接'; if (!$('chat').hidden) error('暂时没连上 Mac。连接恢复后会同步进度，不会自动重发任务。'); }
  finally { polling = false; }
}
$('pairForm').onsubmit = async e => { e.preventDefault(); try { csrf = (await api('pair', { code: $('code').value.replace(/\s/g, ''), lifetime: $('lifetime').value })).csrf; $('code').value = ''; await poll(); } catch(e) { error(e.message); } };
$('sessions').onchange = async () => { if (runId) { $('sessions').value = current; error('先等待当前任务完成，再切换手机上的对话。'); return; } viewGeneration += 1; current = $('sessions').value; await history().catch(e => error(e.message)); };
$('refresh').onclick = () => sessions().catch(e => error(e.message));
$('composer').onsubmit = async e => { e.preventDefault(); const text = $('message').value.trim(); if (!text || !current) return; $('send').disabled = true; viewGeneration += 1; try { if (pendingSend && (pendingSend.message !== text || pendingSend.sessionId !== current)) throw Error('上一条消息是否接纳还未确认，请先刷新核对，或重试原消息。'); pendingSend ||= { requestId: crypto.randomUUID(), sessionId: current, message: text }; sessionStorage.setItem('pupu-pending-send', JSON.stringify(pendingSend)); const response = await api('send', pendingSend); runId = response.runId; ownRunId = response.runId; pendingSend = null; sessionStorage.removeItem('pupu-pending-send'); bubble('user', text); $('message').value = ''; } catch(e) { error(e.message); } };
$('stop').onclick = async () => { if (runId) await api('stop', { runId }).catch(e => error(e.message)); };
$('foldersButton').onclick = () => $('folders').showModal(); $('closeFolders').onclick = () => $('folders').close();
$('folderForm').onsubmit = async e => { e.preventDefault(); try { await api('folder', { requestId: crypto.randomUUID(), path: $('folderPath').value }); $('folders').close(); } catch(e) { error(e.message); } };
void poll(); setInterval(poll, 1200);

async function permissionList() {
  const result = await api('permissions', { action: 'list' });
  $('permissionList').replaceChildren();
  if (!result.items?.length) $('permissionList').textContent = '还没有始终允许的操作。';
  for (const item of result.items || []) {
    const row = document.createElement('article');
    const label = document.createElement('p'); label.textContent = item.label;
    const detail = document.createElement('small'); detail.textContent = item.scope;
    const revoke = document.createElement('button'); revoke.textContent = '取消始终允许';
    revoke.onclick = async () => { revoke.disabled = true; try { await api('permissions', { action: 'revoke', id: item.id }); await permissionList(); } catch (e) { error(e.message); revoke.disabled = false; } };
    row.append(label, detail, revoke); $('permissionList').append(row);
  }
}
$('permissionsButton').onclick = async () => { $('permissions').showModal(); try { await permissionList(); } catch (e) { error(e.message); } };
$('closePermissions').onclick = () => $('permissions').close();

let abilityState = null;
async function abilityList() {
  abilityState = await api('abilities', { action: 'list' });
  $('abilityList').replaceChildren();
  for (const item of abilityState.items) {
    const row = document.createElement('article');
    const title = document.createElement('h3'); title.textContent = item.title;
    const description = document.createElement('p'); description.textContent = item.description;
    const status = document.createElement('small'); status.textContent = `${item.status} · ${item.source}`;
    const toggle = document.createElement('button'); toggle.textContent = item.enabled ? '关闭' : '开启';
    toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-checked', String(item.enabled));
    toggle.setAttribute('aria-label', `${item.enabled ? '关闭' : '开启'}${item.title}`);
    toggle.onclick = async () => {
      if (item.enabled && !confirm(`关闭${item.title}？\n${item.impact}`)) return;
      for (const button of $('abilityList').querySelectorAll('button')) button.disabled = true;
      try { await api('abilities', { action: 'set', abilityId: item.id, enabled: !item.enabled, revision: abilityState.revision, confirmImpact: item.enabled }); await abilityList(); }
      catch (e) { error(e.message); await abilityList().catch(() => {}); }
    };
    row.append(title, description, status, toggle);
    if (item.manage === 'permissions') {
      const manage = document.createElement('button'); manage.textContent = '管理权限';
      manage.onclick = () => { $('abilities').close(); $('permissionsButton').click(); };
      row.append(manage);
    }
    $('abilityList').append(row);
  }
}
$('abilitiesButton').onclick = async () => { $('abilities').showModal(); try { await abilityList(); } catch (e) { error(e.message); } };
$('refreshAbilities').onclick = () => abilityList().catch(e => error(e.message));
$('closeAbilities').onclick = () => $('abilities').close();
