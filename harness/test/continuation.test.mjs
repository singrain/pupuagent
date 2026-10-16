import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';

// Offline proof of the SDK's native continuation hook, before any product change:
// finishTurn({ action: 'continue' }) must cause exactly one more provider request,
// returning undefined must settle the run, and a bounded controller must stop when its
// budget is exhausted. Fake stream only; no network, no model, no session.

const user = text => ({ role: 'user', content: text, timestamp: Date.now() });

function assistantMessage(id, text) {
  return {
    role: 'assistant',
    api: 'openai-completions',
    provider: 'pupu-custom',
    model: 'pupu-test',
    timestamp: Date.now(),
    id,
    content: text ? [{ type: 'text', text }] : [],
    stopReason: 'stop',
    usage: { input: 1, output: 1 },
  };
}

/// Runs one prompt against a fake model and counts provider requests.
async function runPrompt({ finishTurn, maxContinuations = Infinity }) {
  let calls = 0;
  let continuations = 0;
  const agent = new Agent({
    streamFn: () => {
      const index = calls++;
      const partial = assistantMessage(`msg${index}`, '');
      const stream = createAssistantMessageEventStream();
      setTimeout(() => {
        stream.push({ type: 'start', partial });
        partial.content = [{ type: 'text', text: '' }];
        stream.push({ type: 'text_start', contentIndex: 0, partial });
        partial.content[0].text = `reply${index}`;
        stream.push({ type: 'text_delta', contentIndex: 0, delta: `reply${index}`, partial });
        stream.push({ type: 'text_end', contentIndex: 0, content: partial.content[0].text, partial });
        stream.push({ type: 'done', message: partial });
        stream.end(partial);
      }, 5);
      return stream;
    },
    initialState: { systemPrompt: 'p', tools: [], messages: [user('开始')] },
    finishTurn: turn => {
      void turn;
      if (!finishTurn) return undefined;
      if (continuations >= maxContinuations) return undefined;
      continuations += 1;
      return { action: 'continue' };
    },
  });
  await agent.prompt('第一条');
  await agent.waitForIdle();
  return {
    calls,
    continuations,
    transcript: agent.state.messages.length,
    roles: agent.state.messages.map(m => `${m.role}${m.content && typeof m.content !== 'string' && m.content[0]?.type === 'toolResult' ? ':toolResult' : ''}`),
  };
}

test('finishTurn action=continue causes exactly one more provider request', async () => {
  const none = await runPrompt({});
  assert.equal(none.calls, 1, 'without a decision the run settles after one request');

  const once = await runPrompt({ finishTurn: true, maxContinuations: 1 });
  assert.equal(once.calls, 2, 'one continue means one extra provider request');
  assert.equal(once.continuations, 1);

  const twice = await runPrompt({ finishTurn: true, maxContinuations: 2 });
  assert.equal(twice.calls, 3, 'each continue adds exactly one request');
});

test('a bounded controller stops even when the hook keeps asking', async () => {
  // The default budget from the assessment: at most 3 extra provider turns.
  const bounded = await runPrompt({ finishTurn: true, maxContinuations: 3 });
  assert.equal(bounded.calls, 4, 'three extra turns, then the loop stops');
  assert.equal(bounded.continuations, 3);
});

test('each continued turn is a real turn in the transcript, not a fake user message', t => {
  return runPrompt({ finishTurn: true, maxContinuations: 2 }).then(bounded => {
    // Assert the meaningful part; report the exact shape instead of guessing it.
    assert.equal(bounded.calls, 3);
    assert.equal(bounded.roles.at(-1), 'assistant', 'the last message is a real assistant turn');
    assert.equal(bounded.roles.includes('assistant'), true);
    t.diagnostic(`transcript roles with 2 continuations: ${bounded.roles.join(' | ')}`);
  });
});
