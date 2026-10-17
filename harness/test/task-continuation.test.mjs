import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTaskContinuation } from '../task-continuation.mjs';

const end = (stopReason = 'stop', content = []) => ({ message: { stopReason, content } });
function fixture(options = {}, previous) {
  let requests = 0, aborted = 0;
  const session = { agent: { streamFunction: () => ++requests, finishTurn: previous }, abort: async () => { aborted++; } };
  const controller = createTaskContinuation({ maxRequests: 3, ...options }); controller.attach(session);
  return { controller, session, requests: () => requests, aborted: () => aborted };
}
const report = (c, state = 'continue') => c.tool.execute('state', { state, reason: 'fixture', ...(state === 'continue' ? { next_step: 'fixture remaining work' } : {}) });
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
