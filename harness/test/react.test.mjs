import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';
import { PiEngine, resolveTurnText } from '../agent/pi-engine.mjs';
import { writeJson } from '../store.mjs';

// A reaction is not a message. It rides on the user message it followed, so reopening a
// session must show the same number of lines the person saw, with a face under one of them.
test('a reaction attaches to the last user message instead of becoming its own line', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-react-list-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '在吗', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: '在。', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '👌' });
  manager.appendMessage({ role: 'user', content: '那我先睡了', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '🌙' });

  const opened = await history.open(id, true);
  assert.deepEqual(opened.messages.map(m => m.text), ['在吗', '在。', '那我先睡了']);
  assert.deepEqual(opened.messages.map(m => m.react?.emoji ?? null), ['👌', null, '🌙']);
  assert.equal(opened.messages[1].role, 'assistant');
  // Images and reactions don't replace each other: a reaction must not drop the user message's image.
  assert.deepEqual(opened.messages.map(m => m.images.length), [0, 0, 0]);
  manager.appendCustomEntry('pupu-react', { emoji: '' });
  const again = await history.open(id, true);
  assert.deepEqual(again.messages.map(m => m.text), ['在吗', '在。', '那我先睡了']);
});

// The model sometimes calls react and writes the emoji in the reply: stored as two
// (emoji-only assistant message + react). Only one should show.
test('an emoji the model also wrote as text folds into the single reaction', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-react-twice-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: 'ok', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: '👌', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '👌' });

  const opened = await history.open(id, true);
  assert.deepEqual(opened.messages.map(m => m.text), ['ok'],
    'the emoji is the reaction, not a second line');
  assert.equal(opened.messages[0].react?.emoji, '👌');
});

// Reverse: emoji-only reply without a react is an ordinary reply; don't swallow it.
test('an emoji reply with no reaction stays a message', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-react-plain-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '只回一个表情', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: '😄', timestamp: Date.now() });

  const opened = await history.open(id, true);
  assert.deepEqual(opened.messages.map(m => m.text), ['只回一个表情', '😄']);
  assert.equal(opened.messages[1].react ?? null, null);
});

// Other order: tool first, emoji later. At fold time the reply doesn't exist yet,
// then appears as its own bubble — shown twice.
test('a reaction written before the emoji reply still shows only once', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-react-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '那先不管了。', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '👌' });
  manager.appendMessage({ role: 'assistant', content: '👌', timestamp: Date.now() });

  const opened = await history.open(id, true);
  assert.deepEqual(opened.messages.map(m => m.text), ['那先不管了。'],
    'the reaction is not a second line');
  assert.equal(opened.messages[0].react?.emoji, '👌');
});

// Reaction attached then a real sentence: don't delete the sentence.
test('a reaction does not swallow a real reply that follows it', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-react-real-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '先不管了', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '👌' });
  manager.appendMessage({ role: 'assistant', content: '那我先记着，明天早上再跑一次。', timestamp: Date.now() });

  const opened = await history.open(id, true);
  assert.deepEqual(opened.messages.map(m => m.text), ['先不管了', '那我先记着，明天早上再跑一次。']);
  assert.equal(opened.messages[0].react?.emoji, '👌');
});

// Real storage: after a reaction a reasoning-only message arrives before the emoji text;
// scanning must happen after filtering.
test('an empty assistant entry between them does not hide the duplicate', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-react-gap-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeJson(join(root, 'memory.json'), []);
  const history = new SessionHistory(root);
  const { id } = await history.create();
  const { items } = await history.inventory();
  const manager = SessionManager.open(items.find(s => s.id === id).path, join(root, 'sessions'), root);
  manager.appendMessage({ role: 'user', content: '哦哦，那先不管了。', timestamp: Date.now() });
  manager.appendCustomEntry('pupu-react', { emoji: '👌' });
  manager.appendMessage({ role: 'assistant', content: '', timestamp: Date.now() });
  manager.appendMessage({ role: 'assistant', content: '👌', timestamp: Date.now() });

  const opened = await history.open(id, true);
  assert.deepEqual(opened.messages.map(m => m.text), ['哦哦，那先不管了。']);
  assert.equal(opened.messages[0].react?.emoji, '👌');
});

test('a turn that obeys react and writes no prose resolves to the reaction emoji instead of EMPTY_RESPONSE', () => {
  assert.equal(resolveTurnText({ finalText: '', lastSettledText: '', reactedEmoji: '👌' }), '👌');
  assert.equal(resolveTurnText({ finalText: '   ', lastSettledText: '先说了一句', reactedEmoji: '👌' }), '先说了一句');
  assert.equal(resolveTurnText({ finalText: '最后有正文', lastSettledText: '先说了一句', reactedEmoji: '👌' }), '最后有正文');
  assert.equal(resolveTurnText({ finalText: '', lastSettledText: '', reactedEmoji: '' }), '');
  assert.equal(typeof PiEngine.prototype.reactTools, 'function');
});

