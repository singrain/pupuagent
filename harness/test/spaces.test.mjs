import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Spaces } from '../store/spaces.mjs';

async function sandbox() {
  const root = await mkdtemp(join(tmpdir(), 'pupu-spaces-'));
  const spaces = new Spaces(root);
  await spaces.init();
  return { root, spaces };
}

async function makeSpace(root, name, html = '<html><head><title>数据看板</title></head><body></body></html>') {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'index.html'), html, 'utf8');
  return dir;
}

test('空注册表起步', async () => {
  const { spaces } = await sandbox();
  assert.deepEqual(await spaces.list(), []);
});

test('没有 index.html 的目录不能导入', async () => {
  const { root, spaces } = await sandbox();
  const dir = join(root, 'empty');
  await mkdir(dir, { recursive: true });
  const got = await spaces.add({ path: dir });
  assert.equal(got.ok, false);
  assert.equal(got.error, 'NO_ENTRY');
});

test('不存在的目录不能导入', async () => {
  const { spaces } = await sandbox();
  const got = await spaces.add({ path: '/tmp/definitely-not-here-xyz' });
  assert.equal(got.ok, false);
  assert.equal(got.error, 'NOT_FOUND');
});

test('导入一个目录，标题从 title 标签来', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  const got = await spaces.add({ path: dir });
  assert.equal(got.ok, true);
  assert.equal(got.item.title, '数据看板');
  assert.equal(got.item.path, dir);
  assert.equal((await spaces.list()).length, 1);
});

test('标题读不到时退回目录名', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'reports', '<html><body>no title</body></html>');
  const got = await spaces.add({ path: dir });
  assert.equal(got.ok, true);
  assert.equal(got.item.title, 'reports');
});

test('同一个目录不能加两次', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  await spaces.add({ path: dir });
  const again = await spaces.add({ path: dir });
  assert.equal(again.ok, false);
  assert.equal(again.error, 'DUPLICATE');
});

test('重启后还在', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  await spaces.add({ path: dir });
  const reopened = new Spaces(root);
  await reopened.init();
  assert.equal((await reopened.list()).length, 1);
});

test('重命名', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  const { item } = await spaces.add({ path: dir });
  const got = await spaces.rename(item.id, '  周报  ');
  assert.equal(got.ok, true);
  assert.equal(got.item.title, '周报');
  assert.equal((await spaces.rename(item.id, '   ')).ok, false);
});

test('移除只从列表消失', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  const { item } = await spaces.add({ path: dir });
  const got = await spaces.remove(item.id);
  assert.equal(got.ok, true);
  assert.equal((await spaces.list()).length, 0);
  // The directory is still there
  const check = await spaces.validate(dir);
  assert.equal(check.ok, true, '目录不该被删');
});

test('最近打开的排在前面', async () => {
  const { root, spaces } = await sandbox();
  const first = await spaces.add({ path: await makeSpace(root, 'a') });
  await new Promise(r => setTimeout(r, 5));
  const second = await spaces.add({ path: await makeSpace(root, 'b') });
  await spaces.touch(first.item.id);
  const list = await spaces.list();
  assert.equal(list[0].id, first.item.id);
  assert.equal(list[1].id, second.item.id);
});

test('刷新脚本只接受目录内相对路径', async () => {
  const { root, spaces } = await sandbox();
  const { item } = await spaces.add({ path: await makeSpace(root, 'dash') });
  assert.equal((await spaces.setRefresh(item.id, 'scripts/build.py')).ok, true);
  assert.equal((await spaces.setRefresh(item.id, '/etc/passwd')).ok, false);
  assert.equal((await spaces.setRefresh(item.id, '../outside.py')).ok, false);
});

test('非法 id 不会被当成匹配', async () => {
  const { spaces } = await sandbox();
  assert.equal(spaces.find('../../etc'), null);
  assert.equal(spaces.find(''), null);
});

test('清单里的刷新脚本会出现在列表里', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  await writeFile(join(dir, 'pupu.json'), JSON.stringify({ refresh: 'scripts/build.py' }), 'utf8');
  await spaces.add({ path: dir });
  const [item] = await spaces.list();
  assert.equal(item.refresh, 'scripts/build.py');
});

test('清单改了立刻生效，不用重启', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  await spaces.add({ path: dir });
  assert.equal((await spaces.list())[0].refresh, '');
  await writeFile(join(dir, 'pupu.json'), JSON.stringify({ refresh: 'build.sh' }), 'utf8');
  assert.equal((await spaces.list())[0].refresh, 'build.sh');
});

test('清单里爬出目录的路径直接忽略', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  await writeFile(join(dir, 'pupu.json'), JSON.stringify({ refresh: '../../evil.sh' }), 'utf8');
  await spaces.add({ path: dir });
  assert.equal((await spaces.list())[0].refresh, '');
});

test('坏掉的清单不影响导入和使用', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  await writeFile(join(dir, 'pupu.json'), '{ not json', 'utf8');
  const got = await spaces.add({ path: dir });
  assert.equal(got.ok, true);
  assert.equal((await spaces.list())[0].refresh, '');
});

test('新导入的空间默认不置顶', async () => {
  const { root, spaces } = await sandbox();
  await spaces.add({ path: await makeSpace(root, 'dash') });
  assert.equal((await spaces.list())[0].pinned, false);
});

test('置顶的空间排在前面，取消后回到原顺序', async () => {
  const { root, spaces } = await sandbox();
  const first = await spaces.add({ path: await makeSpace(root, 'a') });
  const second = await spaces.add({ path: await makeSpace(root, 'b') });
  await spaces.setPinned(first.item.id, true);
  // Pinned beats recently-opened time: otherwise right-click seems dead.
  assert.equal((await spaces.list())[0].id, first.item.id);
  await spaces.setPinned(first.item.id, false);
  const ids = (await spaces.list()).map(item => item.id);
  assert.equal(ids.includes(second.item.id), true);
});

test('置顶状态会落盘，重开还在', async () => {
  const { root, spaces } = await sandbox();
  const added = await spaces.add({ path: await makeSpace(root, 'dash') });
  await spaces.setPinned(added.item.id, true);
  const reopened = new Spaces(root);
  await reopened.init();
  assert.equal((await reopened.list())[0].pinned, true);
});

test('移除只拆注册，目录和文件都还在', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'dash');
  const added = await spaces.add({ path: dir });
  await spaces.remove(added.item.id);
  assert.equal((await spaces.list()).length, 0);
  // The user's stuff isn't deleted by us — remove really only removes.
  const { readFile } = await import('node:fs/promises');
  assert.ok((await readFile(join(dir, 'index.html'), 'utf8')).includes('title'));
});


test('remote space preview is inert and cannot follow substituted entry links', async () => {
  const { root, spaces } = await sandbox();
  const dir = join(root, 'page');
  await mkdir(dir);
  const entry = join(dir, 'index.html');
  await writeFile(entry, '<h2 onclick="secret()">Overview</h2><div hidden>secret</div><iframe src="secret"></iframe><style>secret</style><table><tr><td>Revenue</td></tr></table>');
  const { item } = await spaces.add({ path: dir });
  const render = JSON.stringify(await spaces.preview(item.id));
  assert.match(render, /Overview/);
  assert.match(render, /Revenue/);
  assert.doesNotMatch(render, /secret|onclick/);
  await unlink(entry);
  await symlink(join(root, 'spaces.json'), entry);
  await assert.rejects(spaces.preview(item.id));
  await assert.rejects(spaces.preview('../spaces.json'));
});

test('interactive spaces follow local dependencies without browsing unrelated files', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'interactive', `<!doctype html>
    <link rel="stylesheet" href="./assets/app.css?v=2">
    <script type="module" src="./assets/app.js"></script>
    <img src="banner%20blue.png"><script>fetch('data.json?rev=42')</script>`);
  await mkdir(join(dir, 'assets'));
  for (const [path, value] of Object.entries({
    'assets/app.css': '@import "type.css"; body { background: url(../tile.png) }',
    'assets/type.css': '@font-face { src:url(font.woff2) }',
    'assets/font.woff2': 'font', 'tile.png': 'img', 'banner blue.png': 'img',
    'assets/app.js': "import { series } from './series.mjs'; fetch('./data.json');",
    'assets/series.mjs': 'export const series = [10,20];',
    'data.json': '{"total":84}', 'unreferenced.json': 'private',
  })) await writeFile(join(dir, path), value);
  const { item } = await spaces.add({ path: dir });
  const bundle = await spaces.bundle(item.id);
  assert.equal(bundle.incomplete, false);
  assert.deepEqual(bundle.files.map(f => f.path).sort(), [
    'assets/app.css','assets/app.js','assets/font.woff2','assets/series.mjs','assets/type.css',
    'banner blue.png','data.json','index.html','tile.png',
  ]);
  await writeFile(join(dir, 'data.json'), '{"total":99}');
  const updated = await spaces.bundle(item.id);
  assert.equal(Buffer.from(updated.files.find(f => f.path === 'data.json').base64, 'base64').toString(), '{"total":99}');
});

test('space packages exclude links, dot files, manifests, remote URLs and parent directories', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root, 'restricted', `<script>
    fetch('../private.json');fetch('%2e%2e/private.json');fetch('.secret.json');fetch('pupu.json');
    fetch('https://example.org/data.json');fetch('linked.json');fetch('other/private.json')
    </script>`);
  await writeFile(join(root, 'private.json'), 'no');
  for (const name of ['.secret.json','pupu.json','data.json']) await writeFile(join(dir, name), '{}');
  await symlink(join(root, 'private.json'), join(dir, 'linked.json'));
  await symlink(root, join(dir, 'other'));
  const { item } = await spaces.add({ path: dir });
  const bundle = await spaces.bundle(item.id);
  assert.equal(bundle.incomplete, true);
  assert.deepEqual(bundle.files.map(f => f.path), ['index.html']);
  await unlink(join(dir, 'index.html'));
  await symlink(join(root, 'private.json'), join(dir, 'index.html'));
  await assert.rejects(spaces.bundle(item.id));
  await assert.rejects(spaces.bundle('../private.json'));
});

test('bundling a space never fetches news images before device consent', async () => {
  const { spaceBundle } = await import('../store/space-bundle.mjs');
  const { readFile } = await import('node:fs/promises');
  const { root } = await sandbox();
  const dir = await makeSpace(root, 'news', "<script>fetch('data.json')</script>");
  const image = 'https://images.example.org/photo.jpg';
  const url = 'https://example.org/story';
  const original = JSON.stringify({ news: [
    { image, url }, { image }, { image: '' }, { image: 'https://images.example.org/missing.jpg' },
    { image: 'local.png' },
  ], other: { image: 'https://ignored.example.org/' } });
  const path = join(dir, 'data.json');
  await writeFile(path, original);
  const bundle = await spaceBundle(dir, () => assert.fail('unapproved access'));
  assert.equal(Buffer.from(bundle.files.find(f => f.path === 'data.json').base64, 'base64').toString(),original);
  assert.equal(await readFile(path, 'utf8'), original);
});

test('linked pages include nested dependencies and declared downloads without enumerating the directory', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root,'pages', `
    <a href="reports/day.html?view=compact#chart">Day</a>
    <a href="other.json">Unrelated</a><a href="../secret.html">Outside</a>
    <a href="https://example.org/external.html">External</a>`);
  await mkdir(join(dir,'reports'));
  await writeFile(join(dir,'reports/day.html'), `
    <a href="../index.html">Back</a><a href="data.csv" download>Export</a>
    <a href="escape.html">Invalid</a><script src="../shared.js"></script>
    <link rel="stylesheet" href="chart.css"><img src="image.png">`);
  await writeFile(join(dir,'shared.js'),"fetch('chart.json')");
  for (const path of ['reports/data.csv','reports/chart.json','reports/chart.css','reports/image.png',
    'other.json','other.html']) await writeFile(join(dir,path),'');
  await writeFile(join(root,'secret.html'),'private');
  await symlink(join(root,'secret.html'),join(dir,'reports/escape.html'));
  const {item} = await spaces.add({path:dir});
  const {files} = await spaces.bundle(item.id);
  assert.deepEqual(files.map(f => f.path).sort(), [
    'index.html','reports/chart.css','reports/chart.json','reports/data.csv','reports/day.html','reports/image.png','shared.js',
  ]);
});

test('local entry redirects and explicit document downloads work without following external redirects', async () => {
  const { root, spaces } = await sandbox();
  const dir = await makeSpace(root,'redirect','<meta http-equiv="refresh" content="0;url=board.html">');
  await writeFile(join(dir,'board.html'), '<a download href="table.xlsx">Export</a><a href="private.pdf">Other</a>');
  await writeFile(join(dir,'table.xlsx'),'data');
  await writeFile(join(dir,'private.pdf'),'private');
  const {item} = await spaces.add({path:dir});
  const bundle = await spaces.bundle(item.id);
  assert.equal(bundle.entryPath,'board.html');
  assert.deepEqual(bundle.files.map(f => f.path), ['index.html','board.html','table.xlsx']);
  await writeFile(join(dir,'index.html'), '<meta http-equiv="refresh" content="0;url=https://example.org/other.html">');
  assert.equal((await spaces.bundle(item.id)).entryPath,undefined);
});

test('embedded local pages are bundled without collecting external, private or unrelated documents', async () => {
  const {spaceBundle} = await import('../store/space-bundle.mjs');
  const {root} = await sandbox();
  const dir = await makeSpace(root,'gallery', `
    <iframe src="child.html?v=1"></iframe>
    <iframe src="https://other.example.org/index.html"></iframe>
    <iframe src="../secret.html"></iframe>
    <iframe src=".hidden.html"></iframe>
    <iframe src="pupu.json"></iframe>`);
  for (const path of ['child.html','other.html','.hidden.html','pupu.json']) await writeFile(join(dir,path),'example');
  await writeFile(join(root,'secret.html'),'private');
  const bundle = await spaceBundle(dir);
  assert.deepEqual(bundle.files.map(f=>f.path),['index.html','child.html']);
});
