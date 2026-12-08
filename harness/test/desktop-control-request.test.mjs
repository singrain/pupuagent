import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PiEngine } from '../agent/pi-engine.mjs';
import { AppStore } from '../store.mjs';
import { DesktopControl } from '../computer/desktop-control.mjs';

test('a text-only model drives an approved fixture and the run releases its control lease', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-control-request-'));
  const requests = [], events = [];
  let text = 'empty', phase = 0;
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw); requests.push(request);
    const previous = request.messages.filter(m => m.role === 'tool').map(m => m.content).join('\n');
    const id = previous.match(/控制会话：([\w-]+)/)?.[1];
    let delta, stop = 'tool_calls';
    const call = (name, args, index = 0) => ({ index, id: `fixture-${phase}-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    if (phase === 0) delta = { role: 'assistant', tool_calls: [call('desktop_begin_control', { bundleId: 'test.fixture', goal: 'type public fixture data' })] };
    else if (phase === 1) {
      delta = { role: 'assistant', tool_calls: [call('desktop_control_step', { controlId: id, action: 'click', elementToken: 's00000001:1' })] };
    } else if (phase === 2) {
      assert.ok(id);
      delta = { role: 'assistant', tool_calls: [call('desktop_control_step', { controlId: id, action: 'type_text', elementToken: 's00000001:1', text: 'PUBLIC_TEXT_MODEL_FIXTURE' })] };
    } else if (phase === 3) {
      assert.match(previous, /PUBLIC_TEXT_MODEL_FIXTURE/);
      delta = { role: 'assistant', tool_calls: [call('report_task_state', { state: 'completed', reason: 'typed value is visible in fresh fixture observation' })] };
    } else { delta = { role: 'assistant', content: '已在公开测试窗口输入并核对。' }; stop = 'stop'; }
    phase++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ id: `r-${phase}`, object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: stop }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(root, { recursive: true, force: true }); });
  const store = new AppStore(root); await store.init();
  const engine = new PiEngine(store); await engine.init();
  let generation = 0;
  engine.desktop = new DesktopControl(root, async name => {
    events.push(name);
    return name === 'desktopAuthorize' ? { pid: 42 } : name === 'desktopSelectWindow' ? { windowId: 7 } : true;
  }, () => ({ start: async () => {}, selectWindow: async () => {}, close: async () => events.push('closed'),
    call: async (name, args) => {
      if (name === 'check_permissions') return { structuredContent: { accessibility: true } };
      if (name === 'list_windows') return { structuredContent: { windows: [{ pid: 42, window_id: 7, title: 'public fixture' }] } };
      if (name === 'type_text') { text = args.text; events.push('typed'); return { content: [{ type: 'text', text: 'requested' }] }; }
      return { content: [{ type: 'text', text: `[1] AXTextField value=${text}` }], structuredContent: { snapshot_id: `s${(++generation).toString(16).padStart(8, '0')}` } };
    },
  }));
  const result = await engine.run({ provider: 'pupu-custom', model: 'fixture', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-only', 'type public data in the approved fixture only', () => {}, false, {});
  assert.equal(result, '已在公开测试窗口输入并核对。');
  assert.equal(requests.length, 5, 'one safe validation rejection is corrected without restarting the control lease');
  assert.ok(requests[0].tools.some(tool => tool.function.name === 'desktop_begin_control'));
  assert.equal(events.filter(e => e === 'typed').length, 1);
  assert.ok(events.indexOf('desktopConfirmAction') < events.indexOf('typed'));
  assert.equal(engine.desktop.active, null);
  assert.ok(events.includes('closed')); assert.ok(events.includes('desktopReleaseTarget'));
  assert.ok(!JSON.stringify(requests).includes('image_url'), 'no vision or screenshot payload needed');
});
