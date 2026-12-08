import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { SessionHistory, fileMarker } from '../store/history.mjs';

// Real PI sessions, real SessionHistory.open. PI's SessionManager loads the file into memory in
// its constructor, so opening before taking the marker would pair a stale snapshot with a newer
// marker: the client stores it, sees "unchanged" forever, and the reply is never shown.
test('a reply appended right after the session loads is never marked as already read', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-open-snapshot-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const history = new SessionHistory(root);
  const chat = await history.create();
  const path = JSON.parse(await readFile(join(root, 'active-session.json'), 'utf8')).path;
  SessionManager.open(path, join(root, 'sessions'), root).appendMessage({ role: 'user', content: '问题', timestamp: Date.now() });

  const realOpen = SessionManager.open;
  let arm = true;
  SessionManager.open = function (...args) {
    const manager = realOpen.apply(this, args);
    // Appended after this load returned: the in-memory snapshot cannot contain it.
    if (arm && args[0] === path) {
      arm = false;
      realOpen.apply(this, args).appendMessage({ role: 'assistant', content: '迟到的回答', timestamp: Date.now() });
    }
    return manager;
  };
  try {
    const response = await history.open(chat.id);
    assert.ok(!response.messages.some(m => m.text === '迟到的回答'), 'the response must not claim to know the late reply');
    assert.notEqual(response.revision, await fileMarker(path), 'the revision must not cover a reply the response never read');
    arm = false;
    const next = await history.open(chat.id);
    assert.ok(next.messages.some(m => m.text === '迟到的回答'), 'the next read sees it');
    assert.equal(next.revision, await fileMarker(path), 'a quiet read is fully bound');
  } finally {
    SessionManager.open = realOpen;
  }
});
