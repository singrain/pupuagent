import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@earendil-works/pi-agent-core';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';

// The installed SDK is the contract under test: steering must inject at the next
// assistant/tool boundary, drain one at a time in order, and never start a run of
// its own. A fake stream keeps this deterministic and offline.

const user = text => ({ role: 'user', content: text, timestamp: Date.now() });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

/// Builds an agent whose model answers `replyN` for the Nth call, streaming slowly
/// enough that a steer can land while the stream is genuinely in flight.
function makeAgent({ steeringMode = 'one-at-a-time', turns = 6 } = {}) {
  const seen = { contexts: [], events: [], userMessages: [] };
  let call = 0;
  const agent = new Agent({
    streamFn: (_model, context) => {
      const index = call++;
      seen.contexts.push((context?.messages ?? []).map(textOf));
      const text = index < turns ? `reply${index}` : 'reply-final';
      const partial = assistantMessage(`msg${index}`, '');
      const stream = createAssistantMessageEventStream();
      setTimeout(() => {
        stream.push({ type: 'start', partial });
        partial.content = [{ type: 'text', text: '' }];
        stream.push({ type: 'text_start', contentIndex: 0, partial });
        for (const chunk of text) {
          partial.content[0].text += chunk;
          stream.push({ type: 'text_delta', contentIndex: 0, delta: chunk, partial });
        }
        stream.push({ type: 'text_end', contentIndex: 0, content: text, partial });
        stream.push({ type: 'done', message: partial });
        stream.end(partial);
      }, 30);
      return stream;
    },
    initialState: { systemPrompt: 'p', tools: [], messages: [user('开始')] },
    steeringMode,
  });
  agent.subscribe(event => {
    seen.events.push(event.type);
    if (event.message?.role === 'user' && event.type.startsWith('message_')) {
      seen.userMessages.push([event.type, typeof event.message.content === 'string'
        ? event.message.content
        : JSON.stringify(event.message.content)]);
    }
  });
  return { agent, seen };
}

const textOf = message => `${message.role}:${typeof message.content === 'string'
  ? message.content
  : JSON.stringify(message.content)}`;

test('steering injects at the next boundary and the model really sees it', async () => {
  const { agent, seen } = makeAgent();
  const run = agent.prompt('第一条');
  await sleep(15);                       // the stream is still in flight
  agent.steer(user('引导A'));
  agent.steer(user('引导B'));
  assert.equal(agent.hasQueuedMessages(), true);
  await run;
  await agent.waitForIdle();

  // Both guidances were adopted, each exactly once, in order, and the transcript
  // shows them as ordinary user messages.
  // The seeded initial message is state rather than an event, so it never appears
  // here; the prompt itself arrives normalized into content parts.
  assert.deepEqual(seen.userMessages
    .filter(([type]) => type === 'message_start')
    .map(([, text]) => text), ['[{"type":"text","text":"第一条"}]', '引导A', '引导B']);
  const transcript = agent.state.messages.map(textOf).join(' | ');
  assert.equal(transcript, 'system:p | user:开始 | user:[{"type":"text","text":"第一条"}]'
    + ' | assistant:[{"type":"text","text":"reply0"}] | user:引导A'
    + ' | assistant:[{"type":"text","text":"reply1"}] | user:引导B'
    + ' | assistant:[{"type":"text","text":"reply2"}]');

  // The proof that matters: the guidance is present in the context the model is
  // given on the following turn — not merely "queued".
  assert.equal(seen.contexts[1].at(-1), 'user:引导A');
  assert.equal(seen.contexts[2].at(-1), 'user:引导B');
  assert.equal(agent.hasQueuedMessages(), false, 'the queue drains with the run');
});

test('one-at-a-time consumes one guidance per boundary, "all" batches them', async () => {
  const one = makeAgent({ steeringMode: 'one-at-a-time' });
  const runOne = one.agent.prompt('第一条');
  await sleep(15);
  one.agent.steer(user('引导A'));
  one.agent.steer(user('引导B'));
  await runOne;
  await one.agent.waitForIdle();
  assert.deepEqual(one.seen.contexts.map(c => c.length), [3, 5, 7]);

  const all = makeAgent({ steeringMode: 'all' });
  const runAll = all.agent.prompt('第一条');
  await sleep(15);
  all.agent.steer(user('引导A'));
  all.agent.steer(user('引导B'));
  await runAll;
  await all.agent.waitForIdle();
  // Both arrive in the same turn: the queue drains together.
  assert.equal(all.seen.contexts.length, 2);
  assert.deepEqual(all.seen.contexts[1].slice(-2), ['user:引导A', 'user:引导B']);
});

test('steering while idle queues text but never starts a run', async () => {
  const { agent, seen } = makeAgent();
  agent.steer(user('空闲时的引导'));
  assert.equal(agent.hasQueuedMessages(), true);
  await sleep(60);
  assert.deepEqual(seen.events, [], 'no run, no events');
  assert.equal(agent.state.messages.map(textOf).join(' | '), 'system:p | user:开始',
    'the transcript is untouched until something starts a run');
  agent.clearSteeringQueue();
  assert.equal(agent.hasQueuedMessages(), false);
});

test('queued guidance can be withdrawn before the boundary consumes it', async () => {
  const { agent } = makeAgent();
  const run = agent.prompt('第一条');
  await sleep(15);
  agent.steer(user('会被撤回'));
  assert.equal(agent.hasQueuedMessages(), true);
  agent.clearSteeringQueue();
  await run;
  await agent.waitForIdle();
  const transcript = agent.state.messages.map(textOf).join(' | ');
  assert.equal(transcript.includes('会被撤回'), false);
  assert.equal(agent.hasQueuedMessages(), false);
});

test('peek exposes only the next guidance in FIFO order', async () => {
  const { agent } = makeAgent();
  const run = agent.prompt('第一条');
  await sleep(15);
  agent.steer(user('引导A'));
  agent.steer(user('引导B'));
  assert.deepEqual(agent.peekQueuedMessages().map(m => m.content), ['引导A']);
  await run;
  await agent.waitForIdle();
});

// A guidance carrying a picture is a block list, not a string. If the SDK dropped the
// image block on the way into the turn, the user would see their own message in the
// transcript while the model never got the picture.
test('a steered picture reaches the next turn intact', async () => {
  const { agent, seen } = makeAgent({ turns: 2 });
  const picture = { type: 'image', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', mimeType: 'image/png' };
  const run = agent.prompt('第一条');
  await sleep(15);
  agent.steer({ role: 'user', content: [{ type: 'text', text: '这张图里的按钮偏了' }, picture], timestamp: Date.now() });
  await run;
  await agent.waitForIdle();

  const injected = agent.state.messages.find(m => m.role === 'user' && Array.isArray(m.content)
    && m.content.some(block => block.type === 'image') && m.content.length === 2);
  assert.ok(injected, 'the transcript keeps the picture block, not just the words');
  assert.equal(injected.content[0].text, '这张图里的按钮偏了');
  assert.deepEqual(injected.content[1], picture);
  assert.ok(seen.contexts.at(-1).some(text => text.includes('"type":"image"')),
    'the model was given the picture, not only the sentence beside it');
});
