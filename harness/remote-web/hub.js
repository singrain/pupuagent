// 总控页：列这台 Mac 记住的机器，点一张就进那台的远程对话页。
// 探测由本机服务端做（见 remote.mjs 的 /api/hub），这样不用管跨域。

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
    const note = machine.online ? '在线' : machine.needsPair ? '配对已失效，重新添加一次' : '离线 · 重新远程连接';
    return `
      <article class="hub-card" data-id="${escapeHtml(machine.id)}" data-url="${escapeHtml(machine.url)}">
        <span class="hub-dot ${state}" aria-hidden="true"></span>
        <div class="hub-body">
          <div class="hub-name" data-role="name">${escapeHtml(machine.name)}</div>
          <div class="hub-url">${escapeHtml(machine.url)}</div>
          <div class="hub-note ${state}">${note} · ${when(machine.checkedAt)}</div>
        </div>
        <div class="hub-card-actions">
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
    throw new Error(value.error || String(response.status));
  }
  return response.json().catch(() => ({}));
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  addErr.hidden = true;
  const name = document.getElementById('fName').value.trim();
  const url = document.getElementById('fUrl').value.trim();
  const code = document.getElementById('fCode').value.trim();
  if (!url || !code) {
    addErr.textContent = '地址和配对码都要填。';
    addErr.hidden = false;
    return;
  }
  try {
    await post('/api/hub/add', { name, url, code });
    dialog.close();
    form.reset();
    await load();
  } catch (error) {
    const message = error.message === 'HUB_PAIR_FAILED'
      ? '配对失败：配对码过期或地址不对，去那台机器重新生成一次。'
      : error.message === 'HUB_URL_INVALID'
        ? '地址不对，要 https:// 开头的完整网址。'
        : error.message === 'HUB_DUPLICATE'
          ? '这台机器已经在列表里了。'
          : `添加失败（${error.message}）。`;
    addErr.textContent = message;
    addErr.hidden = false;
  }
});

document.getElementById('add').addEventListener('click', () => { addErr.hidden = true; dialog.showModal(); });
document.getElementById('addCancel').addEventListener('click', () => dialog.close());
document.getElementById('refresh').addEventListener('click', load);

list.addEventListener('click', async event => {
  const card = event.target.closest('.hub-card');
  if (!card) return;
  const id = card.dataset.id;
  const role = event.target.dataset.role;
  if (role === 'rename') {
    const current = card.querySelector('[data-role="name"]').textContent;
    const name = prompt('改成什么名字？', current);
    if (!name || !name.trim() || name.trim() === current) return;
    await post('/api/hub/rename', { id, name: name.trim() }).catch(() => {});
    await load();
    return;
  }
  if (role === 'remove') {
    if (!confirm('从这台 Mac 的列表里删掉它？不影响那台机器本身。')) return;
    await post('/api/hub/remove', { id }).catch(() => {});
    await load();
    return;
  }
  // 点卡片本身：让本机做一次带凭证的跳转，浏览器拿到 cookie 就直接是对话页，
  // 不用再手动输一遍配对码。
  window.open(`/api/hub/open?id=${encodeURIComponent(id)}`, '_blank');
});

void load();
