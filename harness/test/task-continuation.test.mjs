import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTaskContinuation, reasoningReplayOptions } from '../agent/task-continuation.mjs';

test('reasoning replay compatibility is observed, model-scoped and preserves payload hooks', async () => {
  const model = { api: 'openai-completions', provider: 'fixture', id: 'model-a' };
  const context = { messages: [{ role: 'assistant', provider: 'fixture', model: 'model-a',
    content: [{ type: 'thinking', thinkingSignature: 'reasoning_content', thinking: 'real' }] }] };
  const options = { onPayload: payload => ({ ...payload, marker: true }) };
  assert.equal(reasoningReplayOptions(model, { messages: [] }, options), options);
  assert.equal(reasoningReplayOptions({ ...model, api: 'anthropic-messages' }, context, options), options);
  assert.equal(reasoningReplayOptions({ ...model, id: 'model-b' }, context, options), options);
  const payload = { messages: [{ role: 'assistant', reasoning_content: 'real' },
    { role: 'assistant', content: 'text' }, { role: 'user', content: 'hello' }] };
  const result = await reasoningReplayOptions(model, context, options).onPayload(payload, model);
  assert.equal(result.marker, true);
  assert.equal(result.messages[0].reasoning_content, 'real');
  assert.equal(result.messages[1].reasoning_content, '');
  assert.equal(result.messages[2].reasoning_content, undefined);
  assert.equal(payload.messages[1].reasoning_content, undefined);
});

const end = (stopReason = 'stop', content = []) => ({ message: { stopReason, content } });
function fixture(options = {}, previous) {
  let requests = 0, aborted = 0;
  const session = { agent: { streamFunction: () => ++requests, finishTurn: previous }, abort: async () => { aborted++; } };
  const controller = createTaskContinuation({ maxRequests: 3, ...options }); controller.attach(session);
  return { controller, session, requests: () => requests, aborted: () => aborted };
}
const report = (c, state = 'continue') => c.tool.execute('state', { state, reason: 'fixture', ...(state === 'continue' ? { next_step: 'fixture remaining work', next_step_mode: 'execute_now' } : {}) });
test('continuation consumes explicit claims only at a normal tool-free stop', async t => {
  const { controller: c, session: s } = fixture(); t.after(() => c.dispose());
  await report(c);
  for (let i = 0; i < 8; i++) {
    s.agent.streamFunction();
    assert.equal(await s.agent.finishTurn(end('toolUse', [{ type: 'toolCall' }])), undefined);
    c.recordTool({ toolName: 'file_edit' });
  }
  assert.deepEqual(await s.agent.finishTurn(end()), { action: 'continue' });
  assert.equal(await s.agent.finishTurn(end()), undefined); // no stale claim
});
test('missing, invalid, completed and blocking status never starts continuation', async t => {
  const { controller: c, session: s } = fixture(); t.after(() => c.dispose());
  assert.equal(await s.agent.finishTurn(end()), undefined);
  for (const state of ['completed', 'awaiting_user', 'blocked']) {
    await report(c, state); assert.equal(await s.agent.finishTurn(end()), undefined);
    assert.equal(c.canMarkCompleted, state === 'completed');
  }
  await report(c);
  const result = await c.tool.execute('invalid', { state: 'continue', reason: 'x', next_step: 'x', command: 'forbidden' });
  assert.equal(result.isError, true); assert.equal(await s.agent.finishTurn(end()), undefined);
  for (const stop of ['error', 'aborted', 'length']) {
    await report(c); assert.equal(await s.agent.finishTurn(end(stop)), undefined);
  }
});
test('status churn does not count as work; extra provider requests are capped before dispatch', async t => {
  const { controller: c, session: s, requests } = fixture(); t.after(() => c.dispose());
  await report(c); await s.agent.finishTurn(end());
  for (let i = 0; i < 3; i++) s.agent.streamFunction();
  assert.throws(() => s.agent.streamFunction(), /TASK_CONTINUATION_LIMIT/);
  assert.equal(requests(), 3); assert.equal(c.haltReason, 'budget');
  const other = fixture(); t.after(() => other.controller.dispose());
  await report(other.controller); await other.session.agent.finishTurn(end());
  other.controller.recordTool({ toolName: 'report_task_state' });
  other.controller.recordTool({ toolName: 'capability_help' }); // Documentation lookup is not execution progress.
  await report(other.controller);
  assert.equal(await other.session.agent.finishTurn(end()), undefined);
  assert.equal(other.controller.haltReason, 'no_progress');
});
test('cancellation, existing end decisions and monotonic deadline win', async t => {
  const a = fixture(); t.after(() => a.controller.dispose());
  await report(a.controller); a.controller.stop();
  assert.deepEqual(await a.session.agent.finishTurn(end()), { action: 'end' });
  const b = fixture({}, async () => ({ action: 'end' })); t.after(() => b.controller.dispose());
  await report(b.controller); assert.deepEqual(await b.session.agent.finishTurn(end()), { action: 'end' });
  let clock = 0;
  const d = fixture({ now: () => clock, maxMs: 100000 }); t.after(() => d.controller.dispose());
  await report(d.controller); await d.session.agent.finishTurn(end()); clock = 100001;
  assert.throws(() => d.session.agent.streamFunction(), /TASK_CONTINUATION_LIMIT/);
  assert.equal(d.requests(), 0);
});
test('claims and request budgets are isolated to a run and callbacks retain context', async t => {
  const a = fixture(), b = fixture(); t.after(() => { a.controller.dispose(); b.controller.dispose(); });
  await report(a.controller); assert.equal(await b.session.agent.finishTurn(end()), undefined);
  assert.deepEqual(await a.session.agent.finishTurn(end()), { action: 'continue' });
});
test('default continuation survives the previous five-minute limit but stops at two hours', async t => {
  let clock = 0, requests = 0;
  const c = createTaskContinuation({ now: () => clock });
  const s = { agent: { streamFunction: () => ++requests }, abort: async () => {} };
  c.attach(s); t.after(() => c.dispose());
  await report(c); await s.agent.finishTurn(end());
  clock = 6 * 60 * 1000;
  assert.doesNotThrow(() => s.agent.streamFunction());
  assert.equal(requests, 1);
  clock = 2 * 60 * 60 * 1000;
  assert.throws(() => s.agent.streamFunction(), /TASK_CONTINUATION_LIMIT/);
  assert.equal(requests, 1, 'the expired request must never reach the provider');
});


test('external waits never dispatch an immediate continuation or spend its budget', async t => {
  const { controller: c, session: s, requests } = fixture(); t.after(() => c.dispose());
  const response = await c.tool.execute('wait', { state: 'continue', reason: 'already scheduled', next_step: 'future scheduled fixture check', next_step_mode: 'wait_external' });
  assert.equal(JSON.parse(response.content[0].text).received, 'waiting_external');
  assert.equal(await s.agent.finishTurn(end()), undefined);
  assert.equal(requests(), 0);
  assert.equal(c.canMarkCompleted, false);
});
test('ambiguous legacy continuation reports cannot trigger new requests', async t => {
  const { controller: c, session: s } = fixture(); t.after(() => c.dispose());
  const response = await c.tool.execute('legacy', { state: 'continue', reason: 'fixture', next_step: 'unknown trigger' });
  assert.equal(response.isError, true);
  assert.equal(await s.agent.finishTurn(end()), undefined);
});

const setPlan = (c, items) => c.planTool.execute('plan', { plan: items });

test('a plan with work left refuses to end the turn, whatever the model said', async t => {
  const { controller: c, session: s } = fixture({ maxRequests: 120 }); t.after(() => c.dispose());
  const response = await setPlan(c, [
    { step: '修空值 NPE', status: 'completed' },
    { step: 'AlarmManager 接管响铃', status: 'in_progress' },
    { step: 'Play 后台配 SKU', status: 'blocked' },
  ]);
  assert.equal(JSON.parse(response.content[0].text).open, 1);
  assert.deepEqual(await s.agent.finishTurn(end()), { action: 'continue' });
});

test('a fully checked plan lets the turn end normally', async t => {
  const { controller: c, session: s } = fixture(); t.after(() => c.dispose());
  await setPlan(c, [{ step: '一', status: 'completed' }, { step: '二', status: 'completed' }]);
  assert.equal(await s.agent.finishTurn(end()), undefined);
});

test('a plan waiting entirely on the user ends with blocked, not with another push', async t => {
  const { controller: c, session: s } = fixture(); t.after(() => c.dispose());
  await setPlan(c, [{ step: '要 Play 后台', status: 'blocked' }, { step: '要真机', status: 'blocked' }]);
  assert.equal(await s.agent.finishTurn(end()), undefined);
  assert.equal(c.haltReason, 'blocked');
});

test('a plan that does not move stops after two reminders instead of repeating farewells', async t => {
  const { controller: c, session: s } = fixture({ maxRequests: 200 }); t.after(() => c.dispose());
  await setPlan(c, [{ step: '还要继续', status: 'pending' }]);
  assert.deepEqual(await s.agent.finishTurn(end()), { action: 'continue' });
  assert.deepEqual(await s.agent.finishTurn(end()), { action: 'continue' });
  // Third time still only talking, no step ticked: stop barking.
  assert.equal(await s.agent.finishTurn(end()), undefined);
  assert.equal(c.haltReason, 'no_progress');
});

test('a plan that keeps moving is allowed to continue', async t => {
  const { controller: c, session: s } = fixture({ maxRequests: 200 }); t.after(() => c.dispose());
  await setPlan(c, [{ step: '一', status: 'pending' }, { step: '二', status: 'pending' }]);
  assert.deepEqual(await s.agent.finishTurn(end()), { action: 'continue' });
  await setPlan(c, [{ step: '一', status: 'completed' }, { step: '二', status: 'pending' }]);
  assert.deepEqual(await s.agent.finishTurn(end()), { action: 'continue' });
});

test('the model cannot ask the user in order to skip an unfinished plan', async t => {
  const { controller: c, session: s } = fixture({ maxRequests: 120 }); t.after(() => c.dispose());
  await setPlan(c, [{ step: '还有一条能做', status: 'pending' }]);
  const rejected = await c.tool.execute('state', { state: 'awaiting_user', reason: '想问问用户' });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /PLAN_NOT_FINISHED/);
  assert.deepEqual(await s.agent.finishTurn(end()), { action: 'continue' });
  // After marking it blocked, the same sentence is reasonable.
  await setPlan(c, [{ step: '还有一条能做', status: 'blocked' }]);
  const accepted = await c.tool.execute('state', { state: 'awaiting_user', reason: '缺 Play 后台配置' });
  assert.equal(accepted.isError, undefined);
  assert.equal(await s.agent.finishTurn(end()), undefined);
});
