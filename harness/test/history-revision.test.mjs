import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { boundSnapshot, fileMarker } from '../store/history.mjs';

test('a write that lands during the read is never marked as already seen', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'pupu-snapshot-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'session.jsonl');
  await writeFile(file, '{"message":1}\n');
  // The reader returns the old list while a writer appends: the marker must stay with the old
  // content, otherwise the next comparison sees no change and the new message is lost for good.
  const read = await boundSnapshot(file, async () => { await appendFile(file, '{"message":2}\n'); return ['one']; });
  assert.deepEqual(read.value, ['one']);
  assert.notEqual(await fileMarker(file), read.revision, 'the marker must be older than the file so the next poll re-reads');
  const next = await boundSnapshot(file, async () => ['one', 'two']);
  assert.equal(next.revision, await fileMarker(file), 'a read with no write is fully bound');
  assert.deepEqual(next.value, ['one', 'two']);
});
