import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearAttachmentsInFile } from '../store/attachments-clear.mjs';

// Explicit clearing must be provable offline: these fixtures use temporary directories and
// fabricated sessions only — never a real transcript — and one of them injects a failure to
// show the original file cannot be damaged.

const IMAGE = {
  // Flat, matching what the SDK actually stores: {type:'image', data, mimeType}. An earlier
  // fixture here used a nested `source` envelope, which the real session never contains — the
  // narrowing in the clearer to real payload blocks is what surfaced that mistake.
  type: 'image',
  data: 'A'.repeat(400),
  mimeType: 'image/png',
};
const sessionText = () => [
  JSON.stringify({ role: 'user', content: [{ type: 'text', text: '这是我拍的' }, IMAGE] }),
  JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: '收到' }] }),
  '',
].join('\n');

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'pupu-clear-'));
  const file = join(dir, 'session.jsonl');
  await writeFile(file, sessionText());
  return { dir, file };
}

test('clearing replaces the image bytes but keeps the conversation structure', async () => {
  const { file } = await fixture();
  const before = await readFile(file, 'utf8');
  const result = await clearAttachmentsInFile({ file });

  assert.equal(result.cleared, 1, 'one image block was replaced');
  assert.ok(result.reclaimedBytes > 300, `bytes actually reclaimed (${result.reclaimedBytes})`);

  const after = await readFile(file, 'utf8');
  assert.ok(!after.includes(IMAGE.data), 'the image bytes are gone');
  assert.ok(after.includes('[已清除的附件'), 'a placeholder stands in their place');
  assert.equal(
    after.trim().split('\n').length,
    before.trim().split('\n').length,
    'the message count is unchanged',
  );
  assert.equal(JSON.parse(after.trim().split('\n')[1]).role, 'assistant', 'later messages survive');
  assert.equal(JSON.parse(after.trim().split('\n')[0]).content[0].text, '这是我拍的', 'text is kept');
});

test('clearing twice is a no-op and leaves the file byte-identical', async () => {
  const { file } = await fixture();
  await clearAttachmentsInFile({ file });
  const once = await readFile(file, 'utf8');

  const second = await clearAttachmentsInFile({ file });
  assert.equal(second.cleared, 0, 'nothing left to clear');
  assert.equal(second.unchanged, true);
  assert.equal(await readFile(file, 'utf8'), once, 'idempotent: the file is untouched');
});

test('a failure while replacing leaves the original file intact', async () => {
  const { file } = await fixture();
  const before = await readFile(file, 'utf8');

  const failing = {
    readFile,
    writeFile,
    unlink: async () => {},
    rename: async () => { throw new Error('EIO: injected'); },
  };
  await assert.rejects(() => clearAttachmentsInFile({ file, fs: failing }), /injected/);
  assert.equal(await readFile(file, 'utf8'), before, 'a half-rewritten transcript is never left');
});

test('lines that are not JSON are left exactly as they are', async () => {
  const { file } = await fixture();
  const withNoise = `${await readFile(file, 'utf8')}not json at all\n`;
  await writeFile(file, withNoise);

  await clearAttachmentsInFile({ file });
  const after = await readFile(file, 'utf8');
  assert.ok(after.includes('not json at all'), 'unknown lines are preserved verbatim');
});

test('no image block survives anywhere, which is what the next turn reads back', async () => {
  const { file } = await fixture();
  await clearAttachmentsInFile({ file });

  // The engine opens the session from disk at the start of every run (pi-engine.mjs:112-113),
  // so "the file no longer carries an image block" is the mechanism behind "the next turn
  // will not send the cleared image again". Asserting on the parsed structure, not on a
  // substring, keeps this honest.
  const blocks = [];
  const walk = value => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value && typeof value === 'object') {
      if (value.type === 'image') blocks.push(value);
      Object.values(value).forEach(walk);
    }
  };
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    if (line.trim()) walk(JSON.parse(line));
  }
  assert.deepEqual(blocks, [], 'no image block remains for the next turn to pick up');
});

test('the original permissions survive the replace', async () => {
  const { file } = await fixture();
  await chmod(file, 0o600);

  await clearAttachmentsInFile({ file });

  // A fresh temp file is created with the default mode; without carrying the original across,
  // a 0600 session file would quietly come back as 0644.
  assert.equal((await stat(file)).mode & 0o777, 0o600, '0600 must stay 0600');
});

test('an unreadable line makes the result partial instead of complete', async () => {
  const { file } = await fixture();
  await writeFile(file, `${await readFile(file, 'utf8')}{"broken":\n`);

  const result = await clearAttachmentsInFile({ file });

  assert.ok(result.cleared >= 1, 'the readable attachments are still cleared');
  assert.equal(result.partial, true, 'and the result says so rather than claiming a full clear');
  assert.equal(result.unreadable, 1);
});

test('a session without attachments reports no work and changes nothing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pupu-clear-'));
  const file = join(dir, 'plain.jsonl');
  const plain = `${JSON.stringify({ role: 'user', content: [{ type: 'text', text: '没有图片' }] })}\n`;
  await writeFile(file, plain);

  const result = await clearAttachmentsInFile({ file });
  assert.deepEqual(
    { ...result, partial: result.partial },
    { cleared: 0, reclaimedBytes: 0, unchanged: true, partial: false, unreadable: 0 },
    'no work, nothing written, and nothing claimed as cleared',
  );
  assert.equal(await readFile(file, 'utf8'), plain);
});
