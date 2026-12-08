import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DesktopAccess, readOnlyArguments, driverEnvironment, boundedManifest, boundedText, verifyDriver } from '../computer/computer-use.mjs';

test('desktop dispatch rejects write tools, discovery, configuration, and unknown tools', () => {
  for (const name of ['click', 'type_text', 'run_script', 'install_extension', 'set_config', 'check_for_update', 'computer_use_tools', 'unknown'])
    assert.throws(() => readOnlyArguments(name, { pid: 42 }, 42), /READ_ONLY/);
});
test('read-only parameters cannot smuggle screenshots, paths, another app or unlimited walks', () => {
  assert.deepEqual(readOnlyArguments('list_windows', { pid: 42 }, 42), { pid: 42, on_screen_only: true });
  assert.throws(() => readOnlyArguments('list_windows', { pid: 42, on_screen_only: false }, 42), /ARGUMENT_DENIED/);
  for (const extra of [{ include_screenshot: true }, { screenshot_out_file: '/tmp/no' }, { max_elements: 999999 }, { session: 'other' }])
    assert.throws(() => readOnlyArguments('get_window_state', { pid: 42, window_id: 1, ...extra }, 42), /ARGUMENT_DENIED/);
  assert.throws(() => readOnlyArguments('get_window_state', { pid: 43, window_id: 1 }, 42), /TARGET_MISMATCH/);
  const args = readOnlyArguments('get_window_state', { pid: 42, window_id: 1 }, 42);
  assert.equal(args.include_screenshot, false); assert.equal(args.max_elements, 250); assert.equal(args.timeout_ms, 1500);
});
test('driver launch disables telemetry and update checks without inheriting secrets', () => {
  const env = driverEnvironment('/isolated');
  assert.equal(env.DO_NOT_TRACK, '1'); assert.equal(env.CUA_DRIVER_RS_UPDATE_CHECK, 'false');
  assert.equal(env.CUA_DRIVER_RS_TELEMETRY_ENABLED, 'false'); assert.equal(env.HOME, '/isolated');
  assert.equal(env.OPENAI_API_KEY, undefined);
  const manifest = boundedManifest(42);
  assert.deepEqual(manifest.allow.tools, ['list_windows', 'get_window_state', 'check_permissions']);
  assert.deepEqual(readOnlyArguments('check_permissions', {}, 42), { prompt: false, probe_direct_capture: false });
  assert.throws(() => readOnlyArguments('check_permissions', { prompt: true }, 42), /ARGUMENT_DENIED/);
  assert.deepEqual(manifest.resources.desktop.applications, [42]);
  assert.deepEqual(manifest.resources.desktop.windows, []);
  assert.deepEqual(boundedManifest(42, 7).resources.desktop.windows, [{ pid: 42, window_id: 7 }]);
});
test('runtime integrity fails on replacement, extra code or symlinks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-integrity-')); t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'Fixture.app'); await mkdir(app); await writeFile(join(app, 'file'), 'approved');
  const lock = { files: { file: createHash('sha256').update('approved').digest('hex') } };
  await verifyDriver(app, lock);
  await writeFile(join(app, 'file'), 'replaced'); await assert.rejects(verifyDriver(app, lock), /CHANGED/);
  await writeFile(join(app, 'file'), 'approved'); await writeFile(join(app, 'new-code'), 'extra');
  await assert.rejects(verifyDriver(app, lock), /CHANGED/);
  await rm(join(app, 'new-code')); await symlink(join(app, 'file'), join(app, 'link'));
  await assert.rejects(verifyDriver(app, lock), /PATH/);
});
test('unexpected capture is rejected and text truncation is explicit', () => {
  assert.throws(() => boundedText({ content: [{ type: 'image', data: 'fake' }] }), /UNEXPECTED_IMAGE/);
  assert.match(boundedText({ content: [{ type: 'text', text: 'a'.repeat(50) }] }, 10), /已截断/);
});
function fixture({ denied = false, wrongPid = false, image = false } = {}) {
  const calls = [];
  const driver = { start: async () => calls.push('start'), close: async () => calls.push('close'),
    selectWindow: async id => calls.push(['selectWindow', id]),
    call: async (name, args) => {
      calls.push([name, args]);
      if (name === 'check_permissions') return { structuredContent: { accessibility: true } };
      if (name === 'list_windows') return { structuredContent: { windows: [{ window_id: 7, pid: wrongPid ? 43 : 42 }] } };
      return { content: [{ type: image ? 'image' : 'text', text: 'PUBLIC FIXTURE 42' }] };
    } };
  const host = async (method, args) => {
    calls.push([method, args]);
    if (denied) throw new Error('USER_DECLINED');
    return method === 'desktopAuthorize' ? { pid: 42 } : method === 'desktopSelectWindow' ? { windowId: 7 } : [];
  };
  const access = new DesktopAccess('/isolated', host, () => { calls.push('create'); return driver; });
  return { access, calls };
}
test('approval precedes startup; identity recheck precedes read; release and close follow it', async () => {
  const { access, calls } = fixture();
  const result = await access.tools('fixture-provider')[1].execute('id', { bundleId: 'test.fixture' });
  assert.match(result.content[0].text, /PUBLIC FIXTURE 42/);
  assert.deepEqual(calls.map(c => Array.isArray(c) ? c[0] : c),
    ['desktopAuthorize', 'create', 'start', 'check_permissions', 'list_windows', 'desktopSelectWindow', 'desktopValidateTarget', 'selectWindow', 'get_window_state', 'desktopValidateTarget', 'close', 'desktopReleaseTarget']);
});
test('declined approval never starts a driver', async () => {
  const { access, calls } = fixture({ denied: true });
  await assert.rejects(access.tools()[1].execute('id', { bundleId: 'test.fixture' }), /USER_DECLINED/);
  assert.equal(calls.includes('create'), false);
});
test('cancellation while permission is pending never starts a driver', async () => {
  const abort = new AbortController();
  let started = false, released = false;
  const access = new DesktopAccess('/isolated', async name => {
    if (name === 'desktopAuthorize') { abort.abort(); return { pid: 42 }; }
    released = true;
  }, () => { started = true; });
  await assert.rejects(access.tools()[1].execute('id', { bundleId: 'test.fixture' }, abort.signal));
  assert.equal(started, false); assert.equal(released, true);
});
test('foreign windows and unexpected images fail closed and release the driver', async () => {
  for (const options of [{ wrongPid: true }, { image: true }]) {
    const { access, calls } = fixture(options);
    await assert.rejects(access.tools()[1].execute('id', { bundleId: 'test.fixture' }));
    assert.ok(calls.includes('close')); assert.equal(access.busy, false);
  }
});
test('missing AX trust is explicit and never reaches a window read', async () => {
  const calls = [];
  const access = new DesktopAccess('/isolated', async name => {
    calls.push(name); return name === 'desktopAuthorize' ? { pid: 42 } : true;
  }, () => ({ start: async () => {}, close: async () => calls.push('closed'),
    call: async name => { calls.push(name); return { structuredContent: { accessibility: false } }; } }));
  await assert.rejects(access.tools()[1].execute('id', { bundleId: 'test.fixture' }), /辅助功能/);
  assert.ok(calls.includes('desktopPermissionHelp'));
  assert.ok(!calls.includes('list_windows')); assert.ok(calls.includes('closed'));
});

test('the chosen second window alone is read and audit contains metadata without titles or body', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-window-choice-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls = [];
  const access = new DesktopAccess(root, async (name, args) => {
    if (name === 'desktopAuthorize') return { pid: 42 };
    if (name === 'desktopSelectWindow') {
      assert.equal(args.windows.length, 2);
      assert.equal(args.windows[1].title, 'SECOND_FIXTURE_TITLE');
      return { windowId: 8 };
    }
    return true;
  }, () => ({
    start: async () => {}, close: async () => {}, selectWindow: async id => calls.push(['select', id]),
    call: async (name, args) => {
      if (name === 'check_permissions') return { structuredContent: { accessibility: true } };
      if (name === 'list_windows') return { structuredContent: { windows: [{ pid: 42, window_id: 7, title: 'FIRST_FIXTURE_TITLE' }, { pid: 42, window_id: 8, title: 'SECOND_FIXTURE_TITLE' }] } };
      calls.push(['read', args.window_id]);
      return { content: [{ type: 'text', text: 'PUBLIC_FIXTURE_BODY' }] };
    },
  }));
  const result = await access.tools()[1].execute('id', { bundleId: 'test.fixture' });
  assert.deepEqual(calls, [['select', 8], ['read', 8]]);
  assert.match(result.content[0].text, /可能不完整/);
  const { readFile } = await import('node:fs/promises');
  const audit = await readFile(join(root, 'desktop-read-audit.json'), 'utf8');
  assert.equal(JSON.parse(audit)[0].windowId, 8);
  assert.ok(!audit.includes('FIXTURE_TITLE') && !audit.includes('FIXTURE_BODY'));
});
test('an outstanding native prompt is cancelled immediately and a late approval is released', async () => {
  const signal = new AbortController();
  let resolve, ready;
  const started = new Promise(r => ready = r);
  const calls = [];
  const access = new DesktopAccess('/isolated', (name, args) => {
    calls.push([name, args]);
    if (name === 'desktopAuthorize') return new Promise(r => { resolve = r; ready(); });
    return Promise.resolve(true);
  }, () => { throw new Error('DRIVER_MUST_NOT_START'); });
  const operation = access.tools()[1].execute('id', { bundleId: 'test.fixture' }, signal.signal);
  await started;
  signal.abort();
  await assert.rejects(operation, /abort/i);
  assert.ok(calls.some(c => c[0] === 'desktopCancel'));
  resolve({ pid: 42 });
  await new Promise(r => setImmediate(r));
  assert.ok(calls.some(c => c[0] === 'desktopReleaseTarget'));
  assert.equal(access.busy, false);
});


test('multiple untitled windows cannot be guessed or read before informed approval', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-ambiguous-window-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let read = false, selected = false, closed = false;
  const access = new DesktopAccess(root, async name => {
    if (name === 'desktopAuthorize') return { pid: 42 };
    if (name === 'desktopSelectWindow') selected = true;
    return true;
  }, () => ({ start: async () => {}, close: async () => { closed = true; },
    call: async name => {
      if (name === 'check_permissions') return { structuredContent: { accessibility: true } };
      if (name === 'list_windows') return { structuredContent: { windows: [{ pid: 42, window_id: 7, title: '' }, { pid: 42, window_id: 8, title: '' }] } };
      read = true;
    } }));
  await assert.rejects(access.tools()[1].execute('id', { bundleId: 'test.fixture' }), /没有获得批准/);
  assert.equal(selected, true); assert.equal(read, false); assert.equal(closed, true);
});
