import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopControl, snapshotElements } from '../computer/desktop-control.mjs';
import { boundedManifest, controlArguments } from '../computer/computer-use.mjs';

test('control manifest grants only exact window actions; metadata and readonly manifests stay readonly', () => {
  assert.ok(!boundedManifest(42, null, true).allow.tools.includes('click'));
  assert.ok(!boundedManifest(42, 7).allow.tools.includes('click'));
  assert.deepEqual(boundedManifest(42, 7, true).resources.desktop.windows, [{ pid: 42, window_id: 7 }]);
  assert.ok(boundedManifest(42, 7, true).allow.tools.includes('type_text'));
  for (const tool of ['run_script', 'hotkey', 'launch_app', 'screenshot', 'kill_app', 'set_value'])
    assert.ok(!boundedManifest(42, 7, true).allow.tools.includes(tool));
});
test('action boundary rejects coordinates, modifiers, another target, unknown tokens and excessive inputs', () => {
  const args = { pid: 42, window_id: 7, element_token: 's00000001:1' };
  for (const extra of [{ x: 1, y: 2 }, { modifiers: ['cmd'] }, { scope: 'desktop' }, { delivery_mode: 'foreground' }, { pid: 43 }, { window_id: 8 }, { element_token: 'other:1' }])
    assert.throws(() => controlArguments('click', { ...args, ...extra }, 42, 7));
  assert.throws(() => controlArguments('type_text', { ...args, text: 'x'.repeat(4001) }, 42, 7));
  assert.throws(() => controlArguments('press_key', { ...args, key: 'cmd+q' }, 42, 7));
  assert.throws(() => controlArguments('scroll', { ...args, direction: 'down', amount: 11 }, 42, 7));
  assert.equal(controlArguments('click', args, 42, 7).delivery_mode, 'background');
});
function view(snapshot = 's00000001', text = 'empty') {
  return { content: [{ type: 'text', text: `[0] AXWindow fixture\n[1] AXTextField input value=${text}\n[2] AXButton confirm [actions=[press]]\n[3] AXSecureTextField password\n[4] AXMenuBarItem Apple\n[5] AXTextField PUBLIC_FOLDER [actions=[open,confirm]]` }], structuredContent: { snapshot_id: snapshot } };
}
async function fixture(t, { deny = false, falseApproval = false, failAction = false, failReadback = false, confirmAction, validateTarget, readWindow } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-control-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const events = []; let text = 'empty', generation = 0, acted = false;
  const host = async (name, args) => {
    events.push({ name, args });
    if (name === 'desktopAuthorize') return { pid: 42 };
    if (name === 'desktopSelectWindow') return { windowId: 7 };
    if (name === 'desktopValidateTarget' && validateTarget) return validateTarget();
    if (name === 'desktopConfirmAction') {
      if (confirmAction) return confirmAction();
      if (deny) throw new Error('fixture user denied');
      return !falseApproval;
    }
    return true;
  };
  const driver = { start: async () => events.push({ name: 'start' }), close: async () => events.push({ name: 'close' }),
    selectWindow: async () => { assert.equal(driver.control, true); events.push({ name: 'select' }); },
    call: async (name, args) => {
      events.push({ name, args });
      if (name === 'check_permissions') return { structuredContent: { accessibility: true } };
      if (name === 'list_windows') return { structuredContent: { windows: [{ pid: 42, window_id: 7, title: 'public fixture' }] } };
      if (name === 'get_window_state') {
        if (readWindow) readWindow();
        if (acted && failReadback) throw new Error('fixture readback failed');
        return view(`s${(++generation).toString(16).padStart(8, '0')}`, text);
      }
      acted = true;
      if (name === 'type_text') text = args.text;
      if (failAction) throw new Error('fixture action connection lost');
      return { content: [{ type: 'text', text: 'requested' }] };
    } };
  const access = new DesktopControl(root, host, () => driver);
  t.after(() => access.closeControl());
  const begin = access.tools().find(x => x.name === 'desktop_begin_control');
  const step = access.tools().find(x => x.name === 'desktop_control_step');
  const result = await begin.execute('begin', { bundleId: 'test.fixture', goal: 'public fixture only' });
  return { access, events, step, id: result.details.controlId };
}
test('approved typing is followed by fresh observation; stale tokens and password fields are refused', async t => {
  const f = await fixture(t);
  const result = await f.step.execute('type-once', { controlId: f.id, action: 'type_text', elementToken: 's00000001:1', text: 'PUBLIC_TYPED_FIXTURE' });
  assert.match(result.content[0].text, /PUBLIC_TYPED_FIXTURE/);
  assert.equal(f.events.filter(e => e.name === 'type_text').length, 1);
  assert.ok(f.events.findIndex(e => e.name === 'desktopConfirmAction') < f.events.findIndex(e => e.name === 'type_text'));
  await assert.rejects(f.step.execute('stale', { controlId: f.id, action: 'click', elementToken: 's00000001:2' }), /最新快照/);
  assert.equal(f.events.filter(e => e.name === 'click').length, 0);
  assert.ok(f.access.active, 'a stale token performs no action and can be corrected by read');
  const p = await fixture(t);
  await assert.rejects(p.step.execute('secret', { controlId: p.id, action: 'type_text', elementToken: 's00000001:3', text: 'not-a-password' }), /密码/);
  assert.equal(p.events.filter(e => e.name === 'desktopConfirmAction').length, 0);
});
test('denied or non-affirmative action never dispatches and ends the control lease', async t => {
  for (const options of [{ deny: true }, { falseApproval: true }]) {
    const f = await fixture(t, options);
    await assert.rejects(f.step.execute('denied', { controlId: f.id, action: 'click', elementToken: 's00000001:2' }));
    assert.equal(f.events.filter(e => e.name === 'click').length, 0);
    assert.equal(f.access.active, null); assert.equal(f.access.busy, false);
    assert.ok(f.events.some(e => e.name === 'desktopReleaseTarget'));
  }
});
test('the same tool call cannot execute twice and another session cannot borrow its lease', async t => {
  const f = await fixture(t);
  const args = { controlId: f.id, action: 'click', elementToken: 's00000001:2' };
  await f.step.execute('once', args); await f.step.execute('once', args);
  assert.equal(f.events.filter(e => e.name === 'click').length, 1);
  await assert.rejects(f.step.execute('other', { ...args, controlId: 'foreign' }), /已结束/);
  await assert.rejects(f.step.execute('once', { ...args, action: 'read', elementToken: undefined }), /不正确|不一致/);
});
test('action uncertainty or failed observation closes the lease without any replay', async t => {
  for (const options of [{ failAction: true }, { failReadback: true }]) {
    const f = await fixture(t, options);
    await assert.rejects(f.step.execute('uncertain', { controlId: f.id, action: 'click', elementToken: 's00000001:2' }), /动作可能已发生/);
    assert.equal(f.events.filter(e => e.name === 'click').length, 1);
    assert.equal(f.access.active, null);
  }
});
test('stop closes the lease and prevents all successor actions', async t => {
  const f = await fixture(t);
  await f.access.closeControl();
  await assert.rejects(f.step.execute('after-stop', { controlId: f.id, action: 'click', elementToken: 's00000001:2' }), /已结束/);
  assert.equal(f.events.filter(e => e.name === 'click').length, 0);
  assert.equal(f.access.busy, false);
});
test('snapshot tokens must be backed by the returned snapshot rather than model supplied IDs', () => {
  assert.throws(() => snapshotElements({ content: [{ type: 'text', text: '[1] fake' }] }), /可验证/);
  assert.ok(snapshotElements(view()).elements.has('s00000001:2'));
});


test('a window lease cannot operate the Apple menu exposed in its accessibility snapshot', async t => {
  const f = await fixture(t);
  await assert.rejects(f.step.execute('menu', { controlId: f.id, action: 'click', elementToken: 's00000001:4' }), /系统菜单/);
  assert.equal(f.events.filter(e => e.name === 'click').length, 0);
  assert.equal(f.events.filter(e => e.name === 'desktopConfirmAction').length, 0);
  assert.equal(f.access.active, null);
});


test('clicking an input-only field is rejected before dispatch and correct typing can continue', async t => {
  const f = await fixture(t);
  await assert.rejects(f.step.execute('unsupported-click', { controlId: f.id, action: 'click', elementToken: 's00000001:1' }), /没有执行点击/);
  assert.equal(f.events.filter(e => e.name === 'desktopConfirmAction').length, 0);
  assert.equal(f.events.filter(e => e.name === 'click').length, 0);
  assert.ok(f.access.active);
  const result = await f.step.execute('correct-input', { controlId: f.id, action: 'type_text', elementToken: 's00000001:1', text: 'CORRECTED_PUBLIC_INPUT' });
  assert.match(result.content[0].text, /CORRECTED_PUBLIC_INPUT/);
  assert.equal(f.events.filter(e => e.name === 'type_text').length, 1);
});


test('stop during a pending confirmation prevents a late approval from dispatching', async t => {
  let approve, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const f = await fixture(t, { confirmAction: () => { entered(); return new Promise(resolve => { approve = resolve; }); } });
  const pending = f.step.execute('pending-stop', { controlId: f.id, action: 'click', elementToken: 's00000001:2' });
  const rejected = assert.rejects(pending);
  await waiting;
  await f.access.closeControl();
  approve(true);
  await rejected;
  assert.equal(f.events.filter(e => e.name === 'click').length, 0);
  assert.equal(f.access.active, null);
});

test('target exit after approval prevents dispatch and releases the lease', async t => {
  let closed = false;
  const f = await fixture(t, {
    confirmAction: async () => { closed = true; return true; },
    validateTarget: async () => { if (closed) throw new Error('fixture target exited'); return true; },
  });
  await assert.rejects(f.step.execute('closed-target', { controlId: f.id, action: 'click', elementToken: 's00000001:2' }));
  assert.equal(f.events.filter(e => e.name === 'click').length, 0);
  assert.equal(f.access.active, null);
  assert.ok(f.events.some(e => e.name === 'desktopReleaseTarget'));
});

test('a closed window cannot be refreshed or redirected to another window', async t => {
  let closed = false;
  const f = await fixture(t, { readWindow: () => { if (closed) throw new Error('fixture window missing'); } });
  closed = true;
  await assert.rejects(f.step.execute('closed-window', { controlId: f.id, action: 'read' }));
  assert.equal(f.access.active, null);
  assert.equal(f.events.filter(e => ['click', 'type_text', 'press_key', 'scroll'].includes(e.name)).length, 0);
  assert.equal(f.events.filter(e => e.name === 'list_windows').length, 1, 'does not select a replacement window');
});


test('Finder-style open is explicit, confirmed and dispatched once as the advertised AX open action', async t => {
  const f = await fixture(t);
  await assert.rejects(f.step.execute('not-press', { controlId: f.id, action: 'click', elementToken: 's00000001:5' }), /press/);
  assert.equal(f.events.filter(e => e.name === 'desktopConfirmAction').length, 0);
  await f.step.execute('open-folder', { controlId: f.id, action: 'open', elementToken: 's00000001:5' });
  const approval = f.events.find(e => e.name === 'desktopConfirmAction');
  assert.equal(approval.args.action, 'open');
  const actions = f.events.filter(e => e.name === 'click');
  assert.equal(actions.length, 1); assert.equal(actions[0].args.action, 'open');
  assert.equal(controlArguments('click', actions[0].args, 42, 7).action, 'open');
  assert.throws(() => controlArguments('click', { ...actions[0].args, action: 'show_menu' }, 42, 7));
});

test('open cannot be substituted for press or bypass user denial', async t => {
  const f = await fixture(t);
  await assert.rejects(f.step.execute('not-open', { controlId: f.id, action: 'open', elementToken: 's00000001:2' }), /未提供open/);
  assert.equal(f.events.filter(e => e.name === 'desktopConfirmAction').length, 0);
  const d = await fixture(t, { falseApproval: true });
  await assert.rejects(d.step.execute('deny-open', { controlId: d.id, action: 'open', elementToken: 's00000001:5' }));
  assert.equal(d.events.filter(e => e.name === 'click').length, 0);
  assert.equal(d.access.active, null);
});

test('opening an application uses only the confirmed native host and grants no window control', async () => {
  const calls = [];
  const access = new DesktopControl('/isolated', async (name, args) => { calls.push({ name, args }); return { opened: true }; }, () => { throw new Error('NO_DRIVER_BEFORE_WINDOW_GRANT'); });
  const tool = access.tools().find(x => x.name === 'desktop_open_app');
  await tool.execute('open-app', { bundleId: 'com.apple.finder' });
  assert.equal(calls.length, 1); assert.equal(calls[0].name, 'desktopOpenApplication');
  assert.equal(calls[0].args.bundleId, 'com.apple.finder');
  assert.equal(access.active, null);
  await assert.rejects(tool.execute('path', { bundleId: 'com.apple.finder', path: '/private' }));
  await assert.rejects(tool.execute('invalid', { bundleId: '/Applications/App.app' }));
  assert.equal(calls.length, 1);
});

test('denied application launch is not retried and cancellation never starts a host request', async () => {
  let requests = 0;
  const access = new DesktopControl('/isolated', async () => { requests++; throw new Error('user denied'); });
  const tool = access.tools().find(x => x.name === 'desktop_open_app');
  await assert.rejects(tool.execute('deny', { bundleId: 'com.apple.finder' }));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(tool.execute('stopped', { bundleId: 'com.apple.finder' }, controller.signal));
  assert.equal(requests, 1); assert.equal(access.active, null);
});
