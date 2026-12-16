import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';
import { searchSessionFile } from '../store/session-search.mjs';

const say = async (root, role, text) => {
  const pointer = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8'));
  const manager = SessionManager.open(pointer.path, join(root, 'sessions'), root);
  manager.appendMessage({ role, content: text, timestamp: Date.now() });
};

async function twoSessions(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-search-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const first = await history.create();
  await say(root, 'user', '今天把打水漂的物理参数调了一遍');
  await say(root, 'assistant', '调完了，92 项测试全绿。');
  const second = await history.create();
  await say(root, 'user', 'Rebuild the DMG before shipping');
  return { root, history, first, second };
}

test('a title hit comes before any body hit and carries no snippet', async t => {
  const { history, second } = await twoSessions(t);
  await history.rename(second.id, '打水漂那件事');
  const { hits } = await history.search('打水漂');
  const index = hits.findIndex(hit => hit.sessionId === second.id && hit.messageId == null);
  assert.ok(index >= 0, 'the renamed session is found by its title');
  assert.equal(hits[index].snippet, null);
  assert.equal(hits[index].title, '打水漂那件事');
  const firstBody = hits.findIndex(hit => hit.messageId != null);
  assert.ok(firstBody > index, 'every title hit is listed before the body hits');
});

test('a body hit carries the sentence around the match', async t => {
  const { history, first } = await twoSessions(t);
  const { hits } = await history.search('打水漂');
  const body = hits.filter(hit => hit.messageId != null);
  assert.equal(body.length, 1);
  assert.equal(body[0].sessionId, first.id);
  assert.equal(body[0].role, 'user');
  assert.match(body[0].snippet, /打水漂/);
});

test('matching ignores case for latin text', async t => {
  const { history } = await twoSessions(t);
  const { hits } = await history.search('dmg');
  const body = hits.filter(hit => hit.messageId != null);
  assert.equal(body.length, 1);
  assert.match(body[0].snippet, /DMG/);
});

test('the internal turn context is not searchable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-search-ctx-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  await history.create();
  await say(root, 'user', '帮我看看这个\n\n[PUPU-CONTEXT]\nsecret-marker-xyz\n[/PUPU-CONTEXT]');
  assert.deepEqual((await history.search('secret-marker-xyz')).hits, []);
  const body = (await history.search('帮我看看')).hits.filter(hit => hit.messageId != null);
  assert.equal(body.length, 1, 'the words they typed still match');
});

test('a deleted session disappears from search', async t => {
  const { history, second } = await twoSessions(t);
  await history.rename(second.id, '只有标题里有 rebuild');
  await history.remove(second.id);
  assert.deepEqual((await history.search('rebuild')).hits, []);
});

test('one session contributes at most a few hits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-search-many-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  await history.create();
  for (let i = 0; i < 5; i += 1) await say(root, 'user', `第 ${i} 次说打水漂`);
  const { hits } = await history.search('打水漂');
  // Title hits count separately; body hits are capped per session.
  assert.equal(hits.filter(hit => hit.messageId != null).length, 3);
});

test('a blank query answers with nothing instead of everything', async t => {
  const { history } = await twoSessions(t);
  const result = await history.search('   ');
  assert.deepEqual(result.hits, []);
  assert.equal(result.query, '');
});

test('running out of budget says so rather than pretending the list is complete', async t => {
  const { history, first } = await twoSessions(t);
  const item = (await history.inventory()).items.find(entry => entry.id === first.id);
  const { hits, partial } = await searchSessionFile(item.path, '打水漂', { deadline: 0 });
  assert.deepEqual(hits, []);
  assert.equal(partial, true);
});
