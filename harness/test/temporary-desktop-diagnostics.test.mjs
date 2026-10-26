import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryDesktopDiagnostic as record, diagnosticLimits } from '../temporary-desktop-diagnostics.mjs';
import { DesktopAccess } from '../computer-use.mjs';
import { DesktopControl } from '../desktop-control.mjs';
import { FullComputerUse } from '../computer-full.mjs';

async function fixture(t) {
  const root = await mkdtemp('/private/tmp/pupu-temp-diagnostic-');
  const before = process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS;
  t.after(async () => { if (before === undefined) delete process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS; else process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = before; await rm(root, { recursive: true, force: true }); });
  return root;
}
const read = root => readFile(join(root, 'temporary-desktop-diagnostics.json'), 'utf8');

test('default off and disabled after use do not access or create a diagnostic file', async t => {
  const root = await fixture(t), absent = join(root, 'absent');
  delete process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS;
  await record(absent, { phase: 'read_failed', error: new Error('DESKTOP_WINDOW_AMBIGUOUS') });
  await assert.rejects(stat(absent), { code: 'ENOENT' });
  process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '1';
  await record(root, { phase: 'read_listed', windows: [] });
  const before = await read(root);
  process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '0';
  await record(root, { phase: 'read_failed', error: new Error('DESKTOP_BUSY') });
  assert.equal(await read(root), before);
});

test('only bounded metadata and a known cause code survive; content never reaches disk', async t => {
  const root = await fixture(t); process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '1';
  const privateText = 'PRIVATE_TITLE_AX_SCREENSHOT_SECRET';
  await record(root, { phase: 'read_listed', stage: 'list_windows', pid: 42,
    windows: [{ pid: 42, window_id: 7, title: privateText, is_on_screen: true, layer: 0,
      bounds: { width: 800, height: 600, x: 111, y: 222, secret: privateText }, accessibility_tree: privateText, screenshot: privateText }],
    message: privateText, text: privateText });
  await record(root, { phase: 'read_failed', stage: 'list_windows', error: new Error(privateText, { cause: new Error('DESKTOP_WINDOW_AMBIGUOUS') }) });
  const text = await read(root), rows = JSON.parse(text);
  assert.ok(!text.includes(privateText));
  assert.deepEqual(rows[0].windows[0], { pid: 42, window_id: 7, hasTitle: true, is_on_screen: true, layer: 0, bounds: { width: 800, height: 600 } });
  assert.equal(rows[1].errorCode, 'DESKTOP_WINDOW_AMBIGUOUS');
  assert.equal((await stat(join(root, 'temporary-desktop-diagnostics.json'))).mode & 0o777, 0o600);
  await record(root, { phase: 'read_failed', error: Object.assign(new Error(privateText), { code: privateText }) });
  assert.equal(JSON.parse(await read(root)).at(-1).errorCode, 'UNCLASSIFIED');
});

test('rotation bounds records, bytes, window count and pending writes; corrupt input is replaced', async t => {
  const root = await fixture(t); process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '1';
  await writeFile(join(root, 'temporary-desktop-diagnostics.json'), 'x'.repeat(diagnosticLimits.bytes + 100));
  const windows = Array.from({ length: 500 }, (_, i) => ({ pid: 42, window_id: i, title: 'PRIVATE' }));
  for (let i = 0; i < 40; i++) await record(root, { phase: 'read_listed', pid: i, windows });
  await Promise.all(Array.from({ length: 100 }, (_, i) => record(root, { phase: 'catalog_listed', pid: i, windows })));
  const text = await read(root), rows = JSON.parse(text);
  assert.ok(Buffer.byteLength(text) <= diagnosticLimits.bytes);
  assert.ok(rows.length <= diagnosticLimits.records);
  assert.ok(rows.every(row => Buffer.byteLength(JSON.stringify(row)) <= diagnosticLimits.entryBytes));
  assert.ok(rows.every(row => row.count === 500 && row.windows.length === diagnosticLimits.windows));
  assert.deepEqual(await readdir(root), ['temporary-desktop-diagnostics.json']);
});

test('failed writes resolve quietly and do not block following operations', async t => {
  const root = await fixture(t); process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '1';
  const blocked = join(root, 'not-a-directory'); await writeFile(blocked, 'fixture');
  await record(blocked, { phase: 'read_failed', error: new Error('DESKTOP_BUSY') });
  await record(root, { phase: 'read_failed', error: new Error('DESKTOP_BUSY') });
  assert.equal(JSON.parse(await read(root)).at(-1).errorCode, 'DESKTOP_BUSY');
});

test('a stale temporary symlink cannot overwrite another file', async t => {
  const root = await fixture(t); process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '1';
  const protectedFixture = join(root, 'protected-fixture.txt');
  await writeFile(protectedFixture, 'PUBLIC_UNCHANGED_FIXTURE');
  await symlink(protectedFixture, join(root, 'temporary-desktop-diagnostics.json.tmp'));
  await record(root, { phase: 'read_listed', windows: [] });
  assert.equal(await readFile(protectedFixture, 'utf8'), 'PUBLIC_UNCHANGED_FIXTURE');
  assert.equal(JSON.parse(await read(root)).length, 1);
});

for (const Access of [DesktopAccess, DesktopControl]) test(`${Access.name} logs the real multi-window refusal without selecting or changing policy`, async t => {
  const root = await fixture(t); process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '1';
  const calls = [], driver = { start: async () => {}, close: async () => {}, call: async name => {
    calls.push(name);
    if (name === 'check_permissions') return { structuredContent: { accessibility: true } };
    return { structuredContent: { windows: [{ pid: 42, window_id: 7, title: 'PRIVATE_TITLE' }, { pid: 42, window_id: 8, title: '' }] } };
  } };
  const access = new Access(root, async name => { calls.push(name); return name === 'desktopAuthorize' ? { pid: 42 } : true; }, () => driver);
  t.after(() => access.closeControl?.());
  const name = Access === DesktopControl ? 'desktop_begin_control' : 'desktop_read_app';
  await assert.rejects(access.tools().find(tool => tool.name === name).execute('fixture', { bundleId: 'test.fixture', goal: 'fixture' }), /多个窗口/);
  // Await the writer queue, not the operation: production reads never wait on disk.
  await record(root, { phase: 'read_listed', windows: [] });
  const rows = JSON.parse(await read(root));
  assert.ok(rows.some(row => row.count === 2 && row.windows[0].hasTitle && !row.windows[1].hasTitle));
  assert.ok(rows.some(row => row.errorCode === 'DESKTOP_WINDOW_AMBIGUOUS' && row.stage === 'list_windows'));
  assert.ok(!calls.includes('desktopSelectWindow'));
  assert.ok(!(await read(root)).includes('PRIVATE_TITLE'));
});

test('catalog logs pre-dispatch rejection without executing driver or bypassing stop', async t => {
  const root = await fixture(t); process.env.PUPU_TEMP_DESKTOP_DIAGNOSTICS = '1';
  let launched = false;
  const access = new FullComputerUse(root, async () => { throw Object.assign(new Error('PRIVATE'), { code: 'desktop_denied' }); }, () => { launched = true; throw new Error('must not launch'); });
  t.after(() => access.closeControl());
  await assert.rejects(access.perform('list_windows', {}, 'fixture', { provider: 'fixture' }), /未执行/);
  await record(root, { phase: 'read_listed', windows: [] });
  const error = JSON.parse(await read(root)).find(row => row.phase === 'catalog_failed');
  assert.equal(error.errorCode, 'desktop_denied'); assert.equal(error.dispatched, false); assert.equal(error.stage, 'confirm');
  assert.equal(launched, false); assert.equal(access.catalogRevoked, true);
});
