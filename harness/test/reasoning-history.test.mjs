import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionHistory } from '../store/history.mjs';

/// 思考链要能在回看时还找得到。
///
/// 它写在回答之前（先想后说），所以投影时不能让它自己变成一条消息——
/// 那样对话里会凭空多出一段没人说的话。它挂在后面那条回答上；
/// 后面还没有回答时，它谁也不挂，只是不显示。
test('只有思考、还没有回答时，不凭空多出一条消息', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pupu-reasoning-'));
  const history = new SessionHistory(root);
  const session = await history.create();

  await history.appendReasoning(session.id, '先想想 6 乘 7');

  const opened = await history.open(session.id);
  const withReasoning = opened.messages.filter(m => m.reasoning);
  assert.equal(withReasoning.length, 0);
});
