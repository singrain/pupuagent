import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PiEngine } from '../agent/pi-engine.mjs';
import { FileAccess } from '../store/files.mjs';

// Permission only comes from the user: the tool brings the request; the result goes to the file layer.
// Watch three things: request sent, first batch takes effect, refusal becomes a readable sentence not a retry.
async function fixture(t, answer) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-request-folder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const files = new FileAccess(root, async (method, args) => {
    calls.push({ method, args });
    return answer(calls.length, method, args);
  });
  const [tool] = PiEngine.prototype.folderTools({ files });
  return { root, files, calls, tool };
}

test('请求会带着原因送到用户面前，拿到授权就立刻生效', async t => {
  const granted = ['/Volumes/Work/dataset'];
  const f = await fixture(t, () => granted);
  const result = JSON.parse((await f.tool.execute('call-1', { reason: '要读这个目录里的数据', path: granted[0] })).content[0].text);
  const {requestId} = f.calls[0].args;
  assert.ok(requestId);
  assert.deepEqual(f.calls, [{ method: 'requestFolder', args: { requestId, reason: '要读这个目录里的数据', path: granted[0] } }]);
  assert.deepEqual(result.granted, granted);
  assert.match(result.note, /可以读写/);
  assert.deepEqual(f.files.roots, granted, '授权要真的写进这一轮的文件层，否则下一句还是读不到');
});

test('没给路径就让用户自己选，选完同样生效', async t => {
  const f = await fixture(t, () => ['/Volumes/Work/photos']);
  await f.tool.execute('call-1', { reason: '找图' });
  assert.deepEqual(f.calls[0].args, { requestId: f.calls[0].args.requestId, reason: '找图' });
  assert.deepEqual(f.files.roots, ['/Volumes/Work/photos']);
});

test('用户拒绝时如实说明，并且明确不要再问', async t => {
  const f = await fixture(t, () => []);
  const result = JSON.parse((await f.tool.execute('call-1', { reason: '要读数据' })).content[0].text);
  assert.deepEqual(result.granted, []);
  assert.match(result.note, /不要重复请求/);
  assert.deepEqual(f.files.roots, [], '没授权成功就不能凭空多出目录');
});

test('一轮里只弹一次，第二次直接拒绝', async t => {
  const f = await fixture(t, () => ['/Volumes/Work/a']);
  await f.tool.execute('call-1', { reason: '第一次' });
  await assert.rejects(() => f.tool.execute('call-2', { reason: '第二次' }), /已经请求过一次/);
  assert.equal(f.calls.length, 1);
});

test('没有宿主通道时这个工具根本不出现在工具列表里', () => {
  const files = new FileAccess('/tmp', null);
  assert.deepEqual(PiEngine.prototype.folderTools({ files }), []);
  assert.deepEqual(PiEngine.prototype.folderTools({}), []);
});

test('stop releases both folder dialogs even when the host does not reply', {timeout:2000}, async t => {
  for (const path of [undefined, '/mock/Desktop/operate']) {
    const pending = Promise.withResolvers();
    const f = await fixture(t, () => pending.promise);
    const controller = new AbortController();
    const run = f.tool.execute('call', {reason:'test',path}, controller.signal);
    controller.abort();
    await assert.rejects(run, {name:'AbortError'});
    assert.deepEqual(f.calls[1], {method:'desktopCancel',args:{requestId:f.calls[0].args.requestId}});
    pending.resolve(['/mock/Desktop']);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(f.files.roots, []);
  }
});

test('already stopped folder requests never reach the host', async t => {
  const f = await fixture(t, () => []);
  await assert.rejects(f.tool.execute('call',{reason:'test'},AbortSignal.abort()), {name:'AbortError'});
  assert.equal(f.calls.length,0);
});
