import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { windowCandidates } from '../computer/window-candidates.mjs';
import { DesktopAccess } from '../computer/computer-use.mjs';
import { DesktopControl } from '../computer/desktop-control.mjs';

const records = [
  { pid: 42, window_id: 7, title: '', is_on_screen: true, on_current_space: true, layer: 0, bounds: { width: 1470, height: 852 } },
  { pid: 42, window_id: 8, title: '', is_on_screen: false, bounds: { width: 0, height: 0 } },
  { pid: 42, window_id: 9, title: '', is_on_screen: false, bounds: { width: 759, height: 360 } },
];
test('one shared policy separates visible interactive candidates from broader discovery', () => {
  assert.deepEqual(windowCandidates({ windows: records }, 42).map(w => w.window_id), [7]);
  assert.deepEqual(windowCandidates(records, 42, { visibility: 'all' }).map(w => w.window_id), [7, 9]);
  assert.deepEqual(windowCandidates(records.slice(1), 42), [], 'no automatic off-screen fallback');
});
test('titles and missing geometry do not decide identity or block explicit selection', () => {
  const unknown = [{ pid: 42, window_id: 1 }, { pid: 42, window_id: 2, title: null }, { pid: 42, window_id: 3, title: '  PUBLIC  ' }];
  assert.deepEqual(windowCandidates(unknown, 42), [
    { pid: 42, window_id: 1, title: '' }, { pid: 42, window_id: 2, title: '' }, { pid: 42, window_id: 3, title: 'PUBLIC' },
  ]);
});
test('invalid geometry, foreign identities and duplicates cannot become extra candidates', () => {
  const invalid = [null, {}, { pid: 43, window_id: 7 }, { pid: 42, window_id: -1 }, { pid: 42, window_id: 2 ** 32 },
    { pid: 42, window_id: 20, bounds: { width: -1, height: 20 } }, { pid: 42, window_id: 21, width: NaN },
    { pid: 42, window_id: 22, height: Infinity }, { pid: 42, window_id: 23, size: { width: '800' } },
    { pid: 42, window_id: 24, layer: 1 }, { pid: 42, window_id: 25, on_current_space: false }];
  assert.deepEqual(windowCandidates([...invalid, ...records, records[0]], 42).map(w => w.window_id), [7]);
  assert.throws(() => windowCandidates(records, 0));
  assert.throws(() => windowCandidates(records, 42, { visibility: 'guess' }));
});

async function fixture(t, Access, windows, { selected, denied = false, stale = false, signal, pending } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-window-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = []; let offered;
  const host = async (name, args) => {
    calls.push([name, args]);
    if (name === 'desktopAuthorize') return { pid: 42 };
    if (name === 'desktopSelectWindow') {
      offered = args.windows;
      if (pending) return pending(args);
      if (denied) throw new Error('USER_DECLINED');
      return { windowId: selected ?? args.windows.at(-1).windowId };
    }
    if (name === 'desktopValidateTarget' && stale) throw new Error('DESKTOP_TARGET_MISMATCH');
    return true;
  };
  const driver = { start: async () => {}, close: async () => calls.push(['close']), selectWindow: async id => calls.push(['select', id]),
    call: async (name, args) => {
      calls.push([name, args]);
      if (name === 'check_permissions') return { structuredContent: { accessibility: true } };
      if (name === 'list_windows') return { structuredContent: { windows } };
      return { content: [{ type: 'text', text: 'PUBLIC_SELECTED_WINDOW' }], structuredContent: { snapshot_id: 's00000001', elements: [] } };
    } };
  const access = new Access(root, host, () => driver);
  t.after(() => access.closeControl?.());
  const tool = access.tools().find(tool => tool.name === (Access === DesktopControl ? 'desktop_begin_control' : 'desktop_read_app'));
  return { run: () => tool.execute('fixture', { bundleId: 'test.fixture', goal: 'PUBLIC_FIXTURE' }, signal), calls, offered: () => offered };
}
for (const Access of [DesktopAccess, DesktopControl]) {
  test(`${Access.name}: one visible untitled candidate is still explicitly approved`, async t => {
    const f = await fixture(t, Access, records);
    await f.run();
    assert.deepEqual(f.offered(), [{ windowId: 7, title: '' }]);
    assert.equal(f.calls.find(([name]) => name === 'get_window_state')[1].window_id, 7);
    assert.ok(f.calls.findIndex(([name]) => name === 'desktopSelectWindow') < f.calls.findIndex(([name]) => name === 'get_window_state'));
  });
  test(`${Access.name}: multiple untitled candidates read only the user's chosen identity`, async t => {
    const f = await fixture(t, Access, [records[0], { ...records[0], window_id: 10 }], { selected: 10 });
    await f.run();
    assert.deepEqual(f.offered().map(w => w.windowId), [7, 10]);
    assert.deepEqual(f.calls.filter(([name]) => name === 'get_window_state').map(([, args]) => args.window_id), [10]);
  });
  test(`${Access.name}: all hidden windows require restoring a target, never hidden fallback`, async t => {
    const f = await fixture(t, Access, records.slice(1));
    await assert.rejects(f.run(), /在屏窗口/);
    assert.equal(f.offered(), undefined);
    assert.ok(!f.calls.some(([name]) => name === 'get_window_state'));
  });
  for (const options of [{ denied: true }, { selected: 999 }, { stale: true }]) test(`${Access.name}: refusal, invalid choice or changed process never reads (${JSON.stringify(options)})`, async t => {
    const f = await fixture(t, Access, records, options);
    await assert.rejects(f.run());
    assert.ok(!f.calls.some(([name]) => name === 'get_window_state'));
  });
  test(`${Access.name}: stop while choosing never reads a late approved window`, async t => {
    const controller = new AbortController(); let release, entered;
    const ready = new Promise(resolve => { entered = resolve; });
    const f = await fixture(t, Access, records, { signal: controller.signal, pending: () => new Promise(resolve => { release = resolve; entered(); }) });
    const run = f.run(); await ready;
    controller.abort(); await assert.rejects(run);
    release({ windowId: 7 }); await new Promise(resolve => setImmediate(resolve));
    assert.ok(!f.calls.some(([name]) => name === 'get_window_state'));
  });
}
