import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiEngine } from '../agent/pi-engine.mjs';
import { AppStore } from '../store.mjs';
const call = (name, args) => ({ name, args });
const state = name => call('report_task_state', { state: name, reason: 'fixture only', ...(name === 'continue' ? { next_step: 'finish remaining fixture steps', next_step_mode: 'execute_now' } : {}) });
async function run(t, replies, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-continuation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const requests = [], executed = [];
  let normalIndex = 0, auditIndex = 0;
  if (options.observed) Object.assign(options.observed, { requests, executed });
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const request = JSON.parse(Buffer.concat(chunks)); requests.push(request);
    if (options.reasoningReplay && request.messages.some(m => m.role === 'assistant' && m.reasoning_content === undefined)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'reasoning_content must be passed back', type: 'invalid_request_error' } })); return;
    }
    const audit = request.tools?.length === 1 && (request.tools[0].function?.name || request.tools[0].name) === 'report_task_state' && JSON.stringify(request.system ?? request.messages.filter(m => m.role === 'system')).includes('只读收尾检查器');
    if (audit && options.cancelDuringAudit) { void engine.abort(); res.destroy(); return; }
    const reply = audit ? (options.auditReplies || [[state('completed')]])[auditIndex++] : replies[normalIndex++];
    if (reply === undefined) { res.writeHead(500); res.end('unexpected extra request'); return; }
    const calls = Array.isArray(reply);
    if (options.api === 'anthropic-messages') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = (type, body) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`);
      emit('message_start', { message: { id: `msg-${requests.length}`, type: 'message', role: 'assistant', model: 'fixture', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } });
      const blocks = calls ? reply : [reply];
      blocks.forEach((block, index) => {
        emit('content_block_start', { index, content_block: calls ? { type: 'tool_use', id: `c-${requests.length}-${index}`, name: block.name, input: {} } : { type: 'text', text: '' } });
        emit('content_block_delta', { index, delta: calls ? { type: 'input_json_delta', partial_json: JSON.stringify(block.args) } : { type: 'text_delta', text: block } });
        emit('content_block_stop', { index });
      });
      emit('message_delta', { delta: { stop_reason: calls ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
      emit('message_stop', {}); res.end(); return;
    }
    const delta = calls ? { role: 'assistant', ...(options.toolText ? { content: options.toolText } : {}), ...(options.reasoningReplay && normalIndex === 1 ? { reasoning_content: 'fixture reasoning' } : {}), tool_calls: reply.map(({ name, args }, index) => ({ index, id: `c-${requests.length}-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } : { role: 'assistant', content: reply };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [d, finish] of [[delta, null], [{}, calls ? 'tool_calls' : 'stop']]) {
      res.write(`data: ${JSON.stringify({ id: `r${requests.length}`, object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const store = new AppStore(root); await store.init();
  const engine = new PiEngine(store); await engine.init();
  engine.network = { tools: () => [{ name: 'fixture_step', label: 'Fixture', description: 'Self-created in-memory work only',
    parameters: { type: 'object', properties: { step: { type: 'integer' } }, required: ['step'] },
    execute: async (_id, args) => { executed.push(args.step); return { content: [{ type: 'text', text: 'ok' }], details: {} }; } }] };
  const reply = await engine.run({ provider: 'pupu-custom', model: 'fixture', ...(options.api ? { api: options.api } : {}), baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-only', '请完成八个自建测试步骤',
    delta => { options.onDelta?.(delta); if (options.cancelOnText && delta.includes(options.cancelOnText)) void engine.abort(); }, false, options);
  const files = await readdir(join(root, 'sessions'));
  const entries = (await readFile(join(root, 'sessions', files.find(n => n.endsWith('.jsonl'))), 'utf8')).trim().split('\n').map(JSON.parse);
  return { reply, requests, executed, entries };
}
test('real PI session resumes a premature stop without a new user turn or duplicate work', async t => {
  const steps = n => call('fixture_step', { step: n });
  const result = await run(t, [
    [steps(1), steps(2), steps(3), state('continue')], '三步完成，接着做剩下五步。',
    [steps(4), steps(5), steps(6), steps(7), steps(8), state('completed')], '八步完成。',
  ]);
  assert.equal(result.reply, '八步完成。');
  assert.deepEqual(result.executed, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(result.requests.length, 4);
  for (const r of result.requests) assert.equal(r.messages.filter(m => m.role === 'user').length, 1);
  assert.equal(result.entries.filter(e => e.message?.role === 'user').length, 1);
  assert.equal(result.entries.filter(e => e.message?.role === 'toolResult' && e.message.toolName === 'fixture_step').length, 8);
});
test('original eight-step natural loop is not capped by the extra-request budget', async t => {
  const result = await run(t, [...Array.from({ length: 8 }, (_, i) => [call('fixture_step', { step: i + 1 })]), '八步完成。']);
  assert.equal(result.executed.length, 8); assert.equal(result.requests.length, 10); // 9 original + one read-only audit
});
test('completion and missing state do not create automatic extra turns', async t => {
  const a = await run(t, [[state('completed')], '完成。']); assert.equal(a.requests.length, 2);
  const b = await run(t, ['普通回复。']); assert.equal(b.requests.length, 1);
});
test('status-only continuation is stopped as incomplete rather than spinning', async t => {
  const r = await run(t, [[state('continue')], '接着做。', [state('continue')], '继续。']);
  assert.equal(r.requests.length, 4); assert.equal(r.reply, '继续。');
});
test('real provider budget counts successor tool turns and preserves executed work', async t => {
  const r = await run(t, [[call('fixture_step', { step: 1 }), state('continue')], '接着做。',
    ...Array.from({ length: 120 }, (_, i) => [call('fixture_step', { step: i + 2 })])]);
  assert.equal(r.requests.length, 122); assert.deepEqual(r.executed, Array.from({ length: 121 }, (_, i) => i + 1));
  assert.equal(r.reply, '接着做。');
  assert.equal(r.entries.filter(e => e.message?.role === 'user').length, 1);
});
test('a productive continuation finishes beyond the previous twelve-request limit', async t => {
  const r = await run(t, [
    [call('fixture_step', { step: 1 }), state('continue')], '接着做剩余步骤。',
    ...Array.from({ length: 19 }, (_, i) => [call('fixture_step', { step: i + 2 })]),
    [call('fixture_step', { step: 21 }), state('completed')], '全部完成。',
  ]);
  assert.equal(r.reply, '全部完成。');
  assert.deepEqual(r.executed, Array.from({ length: 21 }, (_, i) => i + 1));
  assert.equal(new Set(r.executed).size, 21);
  assert.equal(r.entries.filter(e => e.message?.role === 'user').length, 1);
});
test('cancelling a real session at its premature stop prevents all extra work', async t => {
  const observed = {};
  await assert.rejects(run(t, [[call('fixture_step', { step: 1 }), state('continue')], '接着做。'],
    { cancelOnText: '接着', observed }), /abort|cancel|REQUEST_FAILED/i);
  assert.deepEqual(observed.executed, [1]); assert.equal(observed.requests.length, 2);
});
test('collaboration messages retain task continuation without a new user turn', async t => {
  const r = await run(t, ['收到。'], { notification: true });
  assert.equal(r.requests.length, 1);
  assert.ok(r.requests[0].tools?.some(t => t.function?.name === 'report_task_state'));
});
test('missing status after real work triggers a read-only review and resumes remaining steps', async t => {
  const steps = n => call('fixture_step', { step: n });
  const r = await run(t, [[steps(1), steps(2), steps(3)], '还差五步，接着做。',
    [steps(4), steps(5), steps(6), steps(7), steps(8), state('completed')], '八步完成。'],
  { auditReplies: [[state('continue')]] });
  assert.equal(r.reply, '八步完成。'); assert.deepEqual(r.executed, [1,2,3,4,5,6,7,8]);
  assert.equal(r.requests.length, 5);
  const audit = r.requests.find(q => q.tools?.length === 1);
  assert.equal(audit.tools[0].function.name, 'report_task_state');
  assert.equal(r.entries.filter(e => e.message?.role === 'user').length, 1);
  assert.equal(r.entries.filter(e => e.message?.role === 'toolResult' && e.message.toolName === 'fixture_step').length, 8);
  assert.equal(r.entries.find(e => e.customType === 'pupu-completion-check')?.data.result, 'continue');
});
test('review cannot execute a task tool or silently accept an invalid answer', async t => {
  const r = await run(t, [[call('fixture_step', { step: 1 })], '先做到这里。'],
    { auditReplies: [[call('fixture_step', { step: 99 })]] });
  assert.deepEqual(r.executed, [1]); assert.equal(r.reply, '先做到这里。');
  assert.equal(r.requests.length, 3);
});
test('reviewed completed work settles; genuine blockers do not restart execution', async t => {
  for (const status of ['completed', 'blocked', 'awaiting_user']) {
    const r = await run(t, [[call('fixture_step', { step: 1 })], '本轮进度。'],
      { auditReplies: [[state(status)]] });
    assert.equal(r.requests.length, 3); assert.deepEqual(r.executed, [1]);
    assert.equal(r.reply, '本轮进度。');
  }
});
test('missing status review failure stays bounded and never replays successful work', async t => {
  const r = await run(t, [[call('fixture_step', { step: 1 })], '接着做。'], { auditReplies: ['没有按协议回答'] });
  assert.equal(r.requests.length, 3); assert.deepEqual(r.executed, [1]); assert.equal(r.reply, '接着做。');
});
test('an inconclusive host review does not interrupt an already delivered weather answer', async t => {
  const visible = [];
  const answer = '深圳今天晴，25°C。来源：天气工具。';
  const r = await run(t, [[call('fixture_step', { step: 1 })], answer],
    { auditReplies: ['not a state report'], onMessage: text => visible.push(text) });
  assert.equal(r.reply, answer);
  assert.deepEqual(visible, [answer]);
  assert.deepEqual(r.executed, [1]);
  assert.equal(r.entries.find(e => e.customType === 'pupu-completion-check')?.data.result, 'unverified');
});
test('the same missing-state fix works through the Anthropic Messages adapter', async t => {
  const r = await run(t, [[call('fixture_step', { step: 1 })], '还有第二步未完成。',
    [call('fixture_step', { step: 2 }), state('completed')], '完成。'],
    { api: 'anthropic-messages', auditReplies: [[state('continue')]] });
  assert.equal(r.reply, '完成。'); assert.deepEqual(r.executed, [1, 2]); assert.equal(r.requests.length, 5);
  const audit = r.requests.find(q => q.tools?.length === 1);
  assert.equal(audit.tools[0].name, 'report_task_state');
  assert.equal(r.entries.filter(e => e.message?.role === 'user').length, 1);
});
test('cancellation during a read-only review prevents continuation', async t => {
  const observed = {};
  await assert.rejects(run(t, [[call('fixture_step', { step: 1 })], '接着做。'],
    { cancelDuringAudit: true, observed }), /REQUEST_ABORTED/);
  assert.deepEqual(observed.executed, [1]); assert.equal(observed.requests.length, 3);
});
test('review cannot restart repeated text-only no-progress answers', async t => {
  const r = await run(t, [[call('fixture_step', { step: 1 })], '接着做。', '还是接着做。'],
    { auditReplies: [[state('continue')]] });
  assert.equal(r.requests.length, 4); assert.deepEqual(r.executed, [1]); assert.equal(r.reply, '还是接着做。');
});
test('a model issuing one tool per request can finish five remaining steps after review', async t => {
  const steps = n => call('fixture_step', { step: n });
  const r = await run(t, [[steps(1), steps(2), steps(3)], '还有五步，接着做。',
    ...Array.from({ length: 5 }, (_, i) => [steps(i + 4)]), '八步完成。'],
    { auditReplies: [[state('continue')], [state('completed')]] });
  assert.equal(r.reply, '八步完成。'); assert.deepEqual(r.executed, [1,2,3,4,5,6,7,8]);
  assert.equal(r.requests.length, 10);
  assert.equal(r.entries.filter(e => e.message?.role === 'user').length, 1);
});
test('observed reasoning replay requirements survive a context-only continuation', async t => {
  const r = await run(t, [[call('fixture_step', { step: 1 })], '还有第二步。',
    [call('fixture_step', { step: 2 }), state('completed')], '完成。'],
    { reasoningReplay: true, auditReplies: [[state('continue')]] });
  assert.deepEqual(r.executed, [1,2]); assert.equal(r.reply, '完成。');
  assert.ok(r.requests.some(q => q.messages.some(m => m.reasoning_content === 'fixture reasoning')));
  assert.ok(r.requests.some(q => q.messages.some(m => m.role === 'assistant' && m.reasoning_content === '')));
});

 test('tool-only work does not add fake assistant messages', async t => {
  const messages = [];
  const r = await run(t, [[call('fixture_step', { step: 1 }), state('completed')], '真正的答复'], {
    onMessage: text => messages.push(text),
  });
  assert.deepEqual(r.executed, [1]);
  assert.deepEqual(messages, ['真正的答复']);
  assert.equal(r.entries.filter(e => e.message?.role === 'assistant').length, 2);
 });

 test('diagnostics compare wire and decoded text without capturing private bodies', async t => {
  const r = await run(t, [[call('fixture_step', { step: 1 }), state('completed')], 'private-fixture-body']);
  const observations = r.entries.filter(e => e.customType === 'pupu-model-stream').map(e => e.data);
  assert.equal(observations.length, 2);
  assert.equal(observations[0].wireTextChars, 0);
  assert.equal(observations[0].decodedTextChars, 0);
  assert.equal(observations[0].decodedToolCalls, 2);
  assert.equal(observations[1].wireTextChars, 'private-fixture-body'.length);
  assert.equal(observations[1].decodedTextChars, 'private-fixture-body'.length);
  assert.ok(observations[1].firstEventMs >= 0);
  assert.ok(!JSON.stringify(observations).includes('private-fixture-body'));
 });

 test('mixed reasoning, text and tools reach display callbacks without losing narration', async t => {
  const deltas = [], messages = [];
  const r = await run(t, [[call('fixture_step', { step: 1 }), state('completed')], '最终结果'], {
    reasoningReplay: true, toolText: '正在处理第一步',
    onDelta: d => deltas.push(d), onMessage: m => messages.push(m),
  });
  assert.deepEqual(messages, ['正在处理第一步', '最终结果']);
  assert.equal(deltas.join(''), '正在处理第一步最终结果');
  const rows = r.entries.filter(e => e.customType === 'pupu-model-stream').map(e => e.data);
  assert.ok(rows[0].wireReasoningChars > 0);
  assert.equal(rows[0].wireTextChars, '正在处理第一步'.length);
  assert.equal(rows[0].decodedTextChars, rows[0].wireTextChars);
  assert.deepEqual(r.executed, [1]);
 });


test('scheduled follow-up waits settle without an extra model response', async t => {
  const visible = [];
  const r = await run(t, [[call('fixture_step', { step: 1 }), call('report_task_state', {
    state: 'continue', reason: 'fixture timer has been scheduled', next_step: 'a future timer reports back', next_step_mode: 'wait_external',
  })], '已经安排好了，到点告诉你。'], { onMessage: text => visible.push(text) });
  assert.equal(r.requests.length, 2, 'no spurious third model call after the final message');
  assert.deepEqual(r.executed, [1]);
  assert.deepEqual(visible, ['已经安排好了，到点告诉你。']);
});
