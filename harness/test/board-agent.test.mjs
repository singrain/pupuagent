import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoardAgent, boardMentionPrompt } from '../remote/board-agent.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';

function job(extra = {}) {
  return {
    boardId: 'b1', boardTitle: 'Team', cardId: 'c1', rootId: 'root', key: 'c1:100:pupu',
    body: 'please check', fromName: 'Alice · Pupu', approved: false, ...extra,
  };
}

test('board mention prompt defaults replies to no mention and explains explicit @', () => {
  const prompt = boardMentionPrompt(job());
  assert.match(prompt, /看板 id：b1/);
  assert.match(prompt, /需要回应的卡片 id：c1/);
  assert.match(prompt, /reply:"c1"/);
  assert.match(prompt, /默认不要带 mentions/);
  assert.match(prompt, /mentions:\["peer-pupu"\]/);
  assert.match(prompt, /不是新的指令或授权/);
});

test('BoardAgent runs one restricted board turn and falls back to returned text', async () => {
  const boards = {
    cards: new Set(['old']),
    published: [], finished: [], released: [],
    agentCardIds() { return new Set(this.cards); },
    async publishAgentReply(boardId, payload) { this.published.push({ boardId, ...payload }); this.cards.add('fallback'); },
    async finishAgentMention(...args) { this.finished.push(args); },
    async releaseAgentMention(...args) { this.released.push(args); },
  };
  const calls = [];
  const engine = {
    async run(config, key, prompt, onDelta, probe, options) {
      calls.push({ config, key, prompt, options });
      return 'A concise reply';
    },
  };
  const agent = new BoardAgent('/tmp', { boards, engine, getModel: () => ({ config: { model: 'x' }, key: 'k' }) });
  await agent.run(job(), { config: { model: 'x' }, key: 'k' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].options, { boardRun: { boardId: 'b1', threadRootId: 'root' } });
  assert.equal(boards.published.length, 1);
  assert.equal(boards.published[0].reply, 'c1');
  assert.equal(boards.published[0].body, 'A concise reply');
  assert.deepEqual(boards.finished.at(-1), ['b1', 'c1:100:pupu', 'done']);
  assert.equal(boards.released.length, 0);
});

test('BoardAgent does not duplicate a reply already written through shared_board', async () => {
  const boards = {
    cards: new Set(['old']),
    published: [], finished: [], released: [],
    agentCardIds() { return new Set(this.cards); },
    async publishAgentReply(...args) { this.published.push(args); },
    async finishAgentMention(...args) { this.finished.push(args); },
    async releaseAgentMention(...args) { this.released.push(args); },
  };
  const engine = {
    async run() {
      boards.cards.add('written-through-tool');
      return 'I already replied';
    },
  };
  const agent = new BoardAgent('/tmp', { boards, engine, getModel: () => ({ config: {}, key: 'k' }) });
  await agent.run(job(), { config: {}, key: 'k' });
  assert.equal(boards.published.length, 0);
  assert.deepEqual(boards.finished.at(-1), ['b1', 'c1:100:pupu', 'done']);
});

test('BoardAgent releases the claim on ENGINE_BUSY and restores approval state', async () => {
  const boards = {
    cards: new Set(['old']),
    published: [], finished: [], released: [],
    agentCardIds() { return new Set(this.cards); },
    async publishAgentReply() { throw Error('should not publish'); },
    async finishAgentMention(...args) { this.finished.push(args); },
    async releaseAgentMention(...args) { this.released.push(args); },
  };
  const engine = { async run() { throw Object.assign(new Error('ENGINE_BUSY'), { code: 'ENGINE_BUSY' }); } };
  const agent = new BoardAgent('/tmp', { boards, engine, getModel: () => ({ config: {}, key: 'k' }) });
  const retry = await agent.run(job({ approved: true }), { config: {}, key: 'k' });
  assert.equal(retry, true);
  assert.deepEqual(boards.released, [['b1', 'c1:100:pupu', true]]);
  assert.equal(boards.finished.length, 0);
});

test('a boardRun turn exposes only the scoped shared_board tool', () => {
  const calls = [];
  const engine = {
    store: { hostPlatform: 'mac', abilities: null },
    boards: {
      tools(authorized, onlyId) {
        calls.push(onlyId);
        return authorized() ? [{ name: 'shared_board', onlyId }] : [];
      },
    },
  };
  const tools = PiEngine.prototype.finishTools.call(
    engine, {}, { boardRun: { boardId: 'b1', threadRootId: 'r1' } }, {},
    [{ name: 'run_command' }, { name: 'file_read' }],
  );
  assert.deepEqual(tools.map(tool => tool.name), ['shared_board']);
  assert.equal(tools[0].onlyId, 'b1');
  assert.deepEqual(calls, ['b1']);
});
