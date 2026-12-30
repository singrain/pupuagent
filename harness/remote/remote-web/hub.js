// Hub page: one machine per card. Status is probed by the local server (/api/hub in remote.mjs).

const list = document.getElementById('list');
const empty = document.getElementById('empty');
const dialog = document.getElementById('addDialog');
const form = document.getElementById('addForm');
const addErr = document.getElementById('addErr');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function when(timestamp) {
  if (!timestamp) return '';
  const minutes = Math.round((Date.now() - timestamp) / 60000);
  if (minutes < 1) return '刚刚检查';
  if (minutes < 60) return `${minutes} 分钟前检查`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前检查`;
  return `${Math.round(hours / 24)} 天前检查`;
}

function render(machines) {
  empty.hidden = machines.length > 0;
  list.innerHTML = machines.map(machine => {
    const state = machine.online ? 'online' : machine.needsPair ? 'stale' : 'offline';
    // Online with a turn running: working mascot; otherwise idle.
    const working = machine.online && machine.busy;
    const picture = working ? 'pupu-working.png' : 'pupu-idle.png';
    const note = machine.online
      ? (working ? '工作中' : '在线')
      : machine.needsPair ? '配对已失效' : '离线';
    const hint = machine.needsPair ? '重新添加一次' : machine.online ? when(machine.checkedAt) : '重新远程连接';
    return `
      <article class="hub-cell ${state}" data-id="${escapeHtml(machine.id)}" data-url="${escapeHtml(machine.url)}">
        <button type="button" class="hub-open" data-role="open" aria-label="进入 ${escapeHtml(machine.name)}">
          <img class="hub-pet" src="/${picture}" alt="" draggable="false">
        </button>
        <div class="hub-meta">
          <div class="hub-name" data-role="name">${escapeHtml(machine.name)}</div>
          <div class="hub-state ${state}"><span class="hub-dot ${state}"></span>${note}</div>
          <div class="hub-sub">${escapeHtml(hint)}</div>
        </div>
        <div class="hub-cell-actions">
          ${machine.online ? '' : '<button type="button" class="hub-btn hub-btn-small" data-role="reconnect">重新连接</button>'}
          <button type="button" class="hub-btn hub-btn-small" data-role="rename">改名</button>
          <button type="button" class="hub-btn hub-btn-small" data-role="remove">删除</button>
        </div>
      </article>`;
  }).join('');
}

async function load() {
  try {
    const response = await fetch('/api/hub');
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    render(data.machines || []);
  } catch (error) {
    list.innerHTML = `<p class="hub-error">列表读取失败（${escapeHtml(error.message)}）。</p>`;
    empty.hidden = true;
  }
}

async function post(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const value = await response.json().catch(() => ({}));
    throw Object.assign(new Error(value.error || String(response.status)), {hint:value.hint});
  }
  return response.json().catch(() => ({}));
}

let editing = null;   // the machine being reconnected; null = add new

form.addEventListener('submit', async event => {
  event.preventDefault();
  addErr.hidden = true;
  const name = document.getElementById('fName').value.trim();
  const url = document.getElementById('fUrl').value.trim();
  const code = document.getElementById('fCode').value.replace(/\s/g, '');
  if (!url || !code) {
    addErr.textContent = '地址和配对码都要填。';
    addErr.hidden = false;
    return;
  }
  try {
    if (editing) await post('/api/hub/reconnect', { id: editing.id, url, code });
    else await post('/api/hub/add', { name, url, code });
    dialog.close();
    editing = null;
    form.reset();
    await load();
  } catch (error) {
    const message = error.message === 'HUB_PAIR_FAILED'
      ? '配对失败：配对码过期或地址不对，去那台机器重新生成一次。'
      : error.message === 'HUB_PAIR_RATE_LIMIT'
        ? '配对尝试太多了，等几分钟再生成新的配对码试一次。'
      : error.message === 'HUB_UNREACHABLE'
        ? '连不上这台机器：请确认地址正确、那台机器醒着并开着随身连接，然后再试一次。'
      : error.message === 'HUB_URL_INVALID'
        ? '地址不对，要 https:// 开头的完整网址。'
        : error.message === 'HUB_DUPLICATE'
          ? '这台机器已经在列表里了。'
          : `操作失败（${error.message}）。`;
    addErr.textContent = error.hint || message;
    addErr.hidden = false;
  }
});

function openDialog(machine) {
  editing = machine || null;
  addErr.hidden = true;
  document.querySelector('#addDialog h2').textContent = machine ? `重新连接 ${machine.name}` : '添加一台 Pupu';
  document.getElementById('fName').value = machine ? machine.name : '';
  document.getElementById('fUrl').value = machine ? machine.url : '';
  document.getElementById('fCode').value = '';
  dialog.showModal();
  if (machine) document.getElementById('fUrl').select();
  else document.getElementById('fName').focus();
}

document.getElementById('add').addEventListener('click', () => openDialog(null));
document.getElementById('addCancel').addEventListener('click', () => dialog.close());
document.getElementById('refresh').addEventListener('click', load);

list.addEventListener('click', async event => {
  const cell = event.target.closest('.hub-cell');
  if (!cell) return;
  const id = cell.dataset.id;
  // Clicks on the image or text count too; only explicitly role'd buttons take other paths.
  const role = event.target.closest('[data-role]')?.dataset.role || 'open';
  if (role === 'rename') {
    const current = cell.querySelector('[data-role="name"]').textContent;
    const name = prompt('改成什么名字？', current);
    if (!name || !name.trim() || name.trim() === current) return;
    await post('/api/hub/rename', { id, name: name.trim() }).catch(() => {});
    await load();
    return;
  }
  if (role === 'reconnect') {
    const name = cell.querySelector('[data-role="name"]').textContent;
    openDialog({ id, name, url: cell.dataset.url || '' });
    return;
  }
  if (role === 'remove') {
    if (!confirm('从这台 Mac 的列表里删掉它？不影响那台机器本身。')) return;
    await post('/api/hub/remove', { id }).catch(() => {});
    await load();
    return;
  }
  if (role === 'open') {
    // An offline machine would open to an error anyway: say so first.
    if (cell.classList.contains('offline') || cell.classList.contains('stale')) {
      showToast('这台现在连不上。去那台机器上把远程连接重新打开，再回这里点刷新。', '关闭');
      return;
    }
    // Treat as an app level: navigate in this tab, not a new window.
    location.href = `/api/hub/open?id=${encodeURIComponent(id)}`;
  }
});

void load();
