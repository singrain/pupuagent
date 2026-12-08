import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SessionManager,
  parseSessionEntries,
  sessionEntryToContextMessages,
} from '@earendil-works/pi-coding-agent';
import { SessionHistory } from '../store/history.mjs';
import { clearAttachmentsInFile } from '../store/attachments-clear.mjs';

// Retention facts for message attachments, proven at runtime against the installed SDK.
// No model, no network, no product changes. An earlier hand-written probe guessed an API
// that does not exist; nothing here relies on guessed accessors.

const IMAGE = Buffer.from('PUPU_FAKE_IMAGE_BYTES_0123456789', 'utf8').toString('base64');

async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-attach-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function withImage(text) {
  return {
    role: 'user',
    timestamp: Date.now(),
    content: [
      { type: 'text', text },
      { type: 'image', data: IMAGE, mimeType: 'image/png' },
    ],
  };
}

function blocksOf(messages) {
  const user = messages.find(message => message.role === 'user');
  if (!Array.isArray(user?.content)) return user?.content ?? null;
  return user.content.map(block => (block.type === 'image'
    ? `image(${block.mimeType}, ${String(block.data).length} chars)`
    : block.type));
}

test('image bytes are written into the session file and replayed into context', async t => {
  const root = await area(t);
  const manager = SessionManager.create(root, join(root, 'sessions'));
  const file = manager.getSessionFile();
  manager.appendMessage(withImage('看看这张图'));

  const onDisk = await readFile(file, 'utf8');
  assert.equal(onDisk.includes(IMAGE), true,
    'the image payload is stored in the local session file, so nothing may claim otherwise');
  assert.equal(onDisk.includes('看看这张图'), true);

  const messages = parseSessionEntries(onDisk).flatMap(entry => sessionEntryToContextMessages(entry));
  assert.deepEqual(blocksOf(messages), ['text', 'image(image/png, 44 chars)'],
    'the next turn context carries the image block');
});

test('a restart replays the same image block from disk', async t => {
  const root = await area(t);
  const sessions = join(root, 'sessions');
  const manager = SessionManager.create(root, sessions);
  const file = manager.getSessionFile();
  manager.appendMessage(withImage('重启前'));

  // Restart: only the file survives; read it back the way the SDK does.
  const reopened = SessionManager.open(file, sessions, root);
  const reopenedFile = reopened.getSessionFile();
  assert.equal(reopenedFile, file);
  const messages = parseSessionEntries(await readFile(reopenedFile, 'utf8'))
    .flatMap(entry => sessionEntryToContextMessages(entry));
  assert.deepEqual(blocksOf(messages), ['text', 'image(image/png, 44 chars)']);
  assert.equal(await stat(reopenedFile).then(s => s.size > 0), true);
});

test('a later turn receives the earlier image in its request context', async t => {
  const root = await area(t);
  const manager = SessionManager.create(root, join(root, 'sessions'));
  manager.appendMessage(withImage('第一轮的图'));
  manager.appendMessage({ role: 'assistant', timestamp: Date.now(), content: [{ type: 'text', text: '收到' }] });
  manager.appendMessage({ role: 'user', timestamp: Date.now(), content: '那第二张呢' });

  const messages = parseSessionEntries(await readFile(manager.getSessionFile(), 'utf8'))
    .flatMap(entry => sessionEntryToContextMessages(entry));
  assert.equal(messages.some(message => Array.isArray(message.content)
    && message.content.some(block => block.type === 'image')), true,
  'the image stays in context for later turns while the session lives');
});

test('ordinary session deletion is a soft delete: the file and its bytes stay', async t => {
  const root = await area(t);
  const history = new SessionHistory(root);
  await history.create();
  const deletable = await history.create();
  // Write into the file this history entry actually owns, so deletion is the only
  // survival question under test.
  const target = await history.target(deletable.id);
  const manager = SessionManager.open(target.path, join(root, 'sessions'), root);
  manager.appendMessage(withImage('软删除后仍在'));
  assert.equal(existsSync(target.path), true);

  await history.remove(deletable.id);
  assert.equal(existsSync(target.path), true,
    'deletion is undoable history hiding; it deliberately retains the PI log');
  assert.equal((await readFile(target.path, 'utf8')).includes(IMAGE), true,
    'so attachment bytes survive an ordinary delete — cleanup needs its own path');

  await history.restore(deletable.id);
  const afterRestore = await history.list();
  const listed = Array.isArray(afterRestore)
    ? afterRestore
    : afterRestore.sessions ?? afterRestore.items ?? [];
  assert.equal(listed.some(session => session.id === deletable.id), true,
    'restore must still work: the undoable delete has to be reversible');
});

test('the protected default session cannot be deleted, so it needs an equivalent clear', async t => {
  const root = await area(t);
  const history = new SessionHistory(root);
  const first = await history.create();
  await assert.rejects(
    history.remove(first.id),
    /DEFAULT_SESSION_PROTECTED/,
    'a protected default session keeps its attachments forever unless a clear path exists',
  );
});

test('explicit attachment clearing reclaims the bytes and keeps the session usable', async t => {
  const root = await area(t);
  const manager = SessionManager.create(root, join(root, 'sessions'));
  const file = manager.getSessionFile();
  manager.appendMessage(withImage('看看这张'));
  manager.appendMessage({ role: 'assistant', timestamp: Date.now(), content: '收到' });
  assert.equal((await readFile(file, 'utf8')).includes(IMAGE), true,
    'precondition: the bytes really are on disk before clearing');

  const result = await clearAttachmentsInFile({ file });
  assert.ok(result.cleared >= 1, 'the image block was replaced rather than left alone');
  assert.ok(result.reclaimedBytes > 0, 'bytes are actually reclaimed, not just hidden');

  const after = await readFile(file, 'utf8');
  assert.equal(after.includes(IMAGE), false,
    'the payload is gone from disk — this is what separates clearing from deleting a session');
  assert.ok(after.includes('[已清除的附件'), 'a placeholder keeps the structure readable');

  // The session must stay usable: reopening it (as the engine does every run) still works and
  // still carries the text.
  const reopened = SessionManager.open(file, join(root, 'sessions'), root);
  const messages = reopened.getBranch().filter(entry => entry.type === 'message');
  assert.ok(messages.length >= 2, 'the conversation is still there after clearing');
});

test('clearing refuses while a turn is running and leaves the file untouched', async t => {
  const root = await area(t);
  const manager = SessionManager.create(root, join(root, 'sessions'));
  const file = manager.getSessionFile();
  manager.appendMessage(withImage('看看这张'));
  const before = await readFile(file, 'utf8');

  const history = new SessionHistory(root);
  const { items } = await history.inventory();
  const id = items[0].id;

  await assert.rejects(() => history.clearAttachments(id, { busy: true }), /SESSION_BUSY/);
  assert.equal(await readFile(file, 'utf8'), before,
    'a refused clear must leave the file byte-identical, and must not run silently in the background');

  const done = await history.clearAttachments(id);
  assert.ok(done.cleared >= 1, 'once idle, the same call really does clear');
  assert.equal((await readFile(file, 'utf8')).includes(IMAGE), false);
});

test('the default session cannot be deleted but can be cleared', async t => {
  const root = await area(t);
  const manager = SessionManager.create(root, join(root, 'sessions'));
  manager.appendMessage(withImage('默认会话里的图'));

  const history = new SessionHistory(root);
  const { defaultId } = await history.inventory();
  assert.ok(defaultId, 'inventory picks a default session');

  // The product promise, asserted as a pair: deleting stays forbidden, clearing is allowed.
  await assert.rejects(() => history.remove(defaultId), /DEFAULT_SESSION_PROTECTED/);
  const result = await history.clearAttachments(defaultId);
  assert.ok(result.cleared >= 1, 'clearing the default session is allowed — only deleting is not');
});

test('a hidden session can still be cleared, without restoring or switching it', async t => {
  const root = await area(t);
  const history = new SessionHistory(root);
  await history.create();
  const second = await history.create();
  const target = await history.target(second.id);
  const manager = SessionManager.open(target.path, history.directory, root);
  manager.appendMessage(withImage('隐藏会话里的图'));
  const before = await readFile(target.path, 'utf8');

  await history.remove(second.id);
  assert.equal(await readFile(target.path, 'utf8'), before,
    'hiding keeps the transcript and its bytes — which is exactly why clearing is separate');

  // Before the fix this threw SESSION_NOT_FOUND: inventory() filters hidden sessions out.
  const result = await history.clearAttachments(second.id);
  assert.ok(result.cleared >= 1, 'a hidden session is still clearable');
  assert.equal((await readFile(target.path, 'utf8')).includes(IMAGE), false,
    'and the bytes are actually reclaimed');

  // Clearing must not undo the hiding or move the active session.
  const { items, activeId } = await history.inventory();
  assert.ok(!items.some(item => item.id === second.id), 'the session stays hidden');
  assert.notEqual(activeId, second.id, 'clearing must not silently switch the active session');
});
