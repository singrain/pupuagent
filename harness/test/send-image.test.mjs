import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { FileAccess } from '../store/files.mjs';

// A 1x1 PNG: real enough, tiny.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AARAAJ/wH0mB0AAAAASUVORK5CYII=', 'base64');

/// A real session and a real folder grant, calling the tool for real.
/// Working dir must differ from data dir (data dir is protected).
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-send-image-data-'));
  const work = await mkdtemp(join(tmpdir(), 'pupu-send-image-work-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(work, { recursive: true, force: true }));
  const folder = join(work, 'work');
  await (await import('node:fs/promises')).mkdir(folder, { recursive: true });
  const image = join(folder, 'chart.png');
  await writeFile(image, PNG);
  await writeFile(join(folder, 'notes.txt'), 'hello', 'utf8');
  const files = new FileAccess(root, null);
  await files.setRoots([folder]);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  const [tool] = PiEngine.prototype.imageTools({ manager, files });
  return { root, work, folder, image, files, manager, history, id, tool };
}

test('发出去的图会出现在对话里，图本身按消息 id 再取', async t => {
  const f = await fixture(t);
  const result = JSON.parse((await f.tool.execute('call-1', { path: f.image, caption: '就是这张' })).content[0].text);
  assert.equal(result.shown, true);
  assert.equal(result.mimeType, 'image/png');

  const opened = await f.history.open(f.id, true);
  const shown = opened.messages.at(-1);
  assert.equal(shown.role, 'assistant');
  assert.equal(shown.text, '就是这张');
  assert.equal(shown.images.length, 1);
  assert.equal(shown.images[0].mimeType, 'image/png');
  assert.ok(shown.id, '要有消息 id，界面才能回头取图');

  const fetched = await f.history.messageImage(f.id, shown.id, 0);
  assert.equal(fetched.mimeType, 'image/png');
  assert.equal(Buffer.from(fetched.data, 'base64').toString('base64'), PNG.toString('base64'), '取回来的必须是同一张');
});

test('没有说明文字的图也照样显示，不会因为 text 为空被丢掉', async t => {
  const f = await fixture(t);
  await f.tool.execute('call-1', { path: f.image });
  const opened = await f.history.open(f.id, true);
  const shown = opened.messages.at(-1);
  assert.equal(shown.text, '');
  assert.equal(shown.images.length, 1);
});

test('不是图片的文件发不出去', async t => {
  const f = await fixture(t);
  await assert.rejects(() => f.tool.execute('call-1', { path: join(f.folder, 'notes.txt') }), /不是图片格式/);
  const opened = await f.history.open(f.id, true);
  assert.equal(opened.messages.length, 0, '拒绝之后不能在对话里留一条空消息');
});

test('授权目录以外的图不许发', async t => {
  const f = await fixture(t);
  const outside = join(f.work, 'outside.png');
  await writeFile(outside, PNG);
  await assert.rejects(() => f.tool.execute('call-1', { path: outside }), /没能读到/);
});

test('相对路径按授权文件夹算', async t => {
  const f = await fixture(t);
  await f.tool.execute('call-1', { path: 'chart.png' });
  const opened = await f.history.open(f.id, true);
  assert.equal(opened.messages.at(-1).images.length, 1);
});

// The model can see HEIC, the UI can't draw it: say so instead of a broken frame.
test('界面画不了的格式不往对话里塞', async t => {
  const f = await fixture(t);
  const heic = join(f.folder, 'photo.heic');
  await writeFile(heic, PNG);
  await assert.rejects(() => f.tool.execute('call-1', { path: heic }), /显示不了/);
  const opened = await f.history.open(f.id, true);
  assert.equal(opened.messages.length, 0);
});
