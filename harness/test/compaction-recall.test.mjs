import assert from 'node:assert/strict';
import test from 'node:test';
import { pickWorkingSet, workingSetNote } from '../agent/compaction-recall.mjs';

const fileOf = (lines, name = 'line') => Array.from({ length: lines }, (_, index) => `${name}-${index + 1}`).join('\n');

test('the working set dedupes and keeps the last few files', () => {
  const picked = pickWorkingSet(['/a.dart', '/b.dart', '/a.dart', '/c.dart', '/d.dart']);
  // Take the latest three backwards (/d, /c, /a), then restore original order.
  assert.deepEqual(picked, ['/a.dart', '/c.dart', '/d.dart']);
});

test('the working set never grows past the limit, however many files there were', () => {
  const many = Array.from({ length: 40 }, (_, index) => `/f${index}.dart`);
  assert.equal(pickWorkingSet(many).length, 3);
  assert.deepEqual(pickWorkingSet([]), []);
  assert.deepEqual(pickWorkingSet(null), []);
});

test('the note carries line numbers and the real total, so the model knows what is missing', async () => {
  const note = await workingSetNote(['/x.dart'], { read: async () => fileOf(400) });
  assert.match(note, /共 400 行，这次显示 1–120 行/);
  assert.match(note, /1\|line-1/);
  assert.match(note, /120\|line-120/);
  assert.ok(!note.includes('121|line-121'), '不能把整份文件塞进来');
  assert.match(note, /file_read 带 offset/);
});

test('a file that cannot be read is skipped instead of failing the note', async () => {
  const note = await workingSetNote(['/gone.dart', '/here.dart'], {
    read: async path => {
      if (path === '/gone.dart') throw new Error('ENOENT');
      return 'hello';
    },
  });
  assert.ok(!note.includes('/gone.dart'));
  assert.match(note, /\/here\.dart/);
});

test('one huge file cannot crowd the note past its character budget', async () => {
  const note = await workingSetNote(['/big.dart', '/small.dart'], {
    read: async () => fileOf(5000, 'x'.repeat(40)),
    maxChars: 5_000,
  });
  assert.ok(note.length < 5_400, `note should stay near the budget, got ${note.length}`);
  assert.match(note, /字符预算用完了/);
});

test('nothing to look at means nothing added to the prompt', async () => {
  assert.equal(await workingSetNote([]), '');
  assert.equal(await workingSetNote(['/gone.dart'], { read: async () => { throw new Error('ENOENT'); } }), '');
});
