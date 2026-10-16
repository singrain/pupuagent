import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CallbackInbox, collaborationEvent } from '../callbacks.mjs';
import { SessionHistory } from '../history.mjs';
import { writeJson } from '../store.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-callback-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const first = await history.create(), second = await history.create();
  let calls = 0;
  const inbox = new CallbackInbox(root, { resolveSession: id => history.target(id), deliver: async (_, target) => { calls++; assert.equal(target.id, first.id); return 'received'; } });
  return { root, history, first, second, inbox, calls: () => calls };
}

test('CLI callback targets only an existing chat, deduplicates and never activates or creates one', async t => {
  const { root, history, first, second, inbox, calls } = await fixture(t);
  const data = { id: 'review-once', sessionId: first.id, message: 'Codex: review complete' };
  await assert.rejects(inbox.enqueue({ ...data, sessionId: 'not-found' }), /SESSION_NOT_FOUND/);
  await assert.rejects(inbox.enqueue({ ...data, id: '../escape' }), /INVALID_REQUEST_ID/);
  await inbox.enqueue(data);
  assert.equal((await inbox.status(data.id)).sender, 'Codex');
  await inbox.enqueue(data);
  await assert.rejects(inbox.enqueue({ ...data, message: 'different' }), /REQUEST_ID_CONFLICT/);
  await inbox.runNext(); await inbox.runNext();
  assert.equal(calls(), 1); assert.equal((await inbox.status(data.id)).status, 'completed');
  assert.equal((await inbox.status(data.id)).response, 'received');
  assert.equal((await history.list()).activeId, second.id);
  assert.equal((await history.list()).items.length, 2);
  await history.remove(second.id);
  await assert.rejects(inbox.enqueue({ ...data, id: 'deleted', sessionId: second.id }), /SESSION_NOT_FOUND/);
  await writeJson(join(root, 'task-session-sample.json'), { path: (await history.target(first.id)).path });
  await assert.rejects(inbox.enqueue({ ...data, id: 'task' }), /SESSION_NOT_FOUND/);
});

test('deleted queued targets fail; claimed callbacks recover as interrupted without replay', async t => {
  const { history, first, second, inbox, calls } = await fixture(t);
  await inbox.enqueue({ id: 'deleted-before-delivery', sessionId: second.id, message: 'Codex notice' });
  await history.remove(second.id);
  await inbox.runNext();
  assert.equal((await inbox.status('deleted-before-delivery')).status, 'failed');
  await inbox.enqueue({ id: 'interrupted', sessionId: first.id, message: 'Codex notice' });
  const claimed = await inbox.status('interrupted');
  await writeJson(inbox.path('interrupted'), { ...claimed, status: 'processing' });
  await inbox.recover(); await inbox.runNext();
  assert.equal((await inbox.status('interrupted')).status, 'interrupted');
  assert.equal(calls(), 0);
});

test('a delivery announces its phases so the UI can show the exchange', async t => {
  const request = { id: 'review-1', sessionId: 'chat-1' };
  const incoming = '[本机协作通知｜发送者：Codex｜回执 review-1]\n正文';
  assert.deepEqual(collaborationEvent(request, 'start', incoming), {
    collaboration: { id: 'review-1', sessionId: 'chat-1', phase: 'start', text: incoming },
  });
  assert.deepEqual(collaborationEvent(request, 'delta', '正在处理'), {
    collaboration: { id: 'review-1', sessionId: 'chat-1', phase: 'delta', text: '正在处理' },
  });
  // A terminal phase carries text only when there is a reply to show.
  assert.deepEqual(collaborationEvent(request, 'done'), {
    collaboration: { id: 'review-1', sessionId: 'chat-1', phase: 'done' },
  });
  assert.deepEqual(collaborationEvent(request, 'done', '做完了').collaboration.text, '做完了');
  assert.equal(collaborationEvent(request, 'failed').collaboration.phase, 'failed');
  assert.throws(() => collaborationEvent(request, 'later'), /INVALID_COLLABORATION_PHASE/);
  assert.throws(() => collaborationEvent(request, 'start', 'x'.repeat(8001)), /CALLBACK_TOO_LARGE/);
  t.diagnostic('Shape only: harness/server.mjs is what emits these during delivery, and its wiring is covered by the integration run.');
});
