import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Boards, MAX_AUTO_REPLY_ROUNDS } from '../remote/boards.mjs';

const lan = n => ({ start() {}, stop() {}, announce() {}, addresses: () => [`http://192.168.0.${n}:39432`] });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'board-mentions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const n of [1, 2]) await mkdir(join(root, String(n)));
  function instance(n) {
    const b = new Boards(join(root, String(n)), {
      lan: lan(n), publicURL: () => `https://device${n}.trycloudflare.com`,
      transport: async (url, p) => (n === 1 ? right : left).receive(p, url.startsWith('https')),
    });
    b.tick = () => {};
    t.after(() => b.close());
    return b;
  }
  const left = instance(1), right = instance(2);
  for (const b of [left, right]) await b.action({ action: 'settings', enabled: true, internet: true });
  const { boards: [{ id }] } = await left.action({ action: 'create', title: 'Mentions', name: 'Alice' });
  const { invitation } = await left.action({ action: 'invite', id });
  await right.action({ action: 'join', invitation, name: 'Bob' });
  await right.sync(id);
  const code = right.view().boards[0].code;
  await left.action({ action: 'accept', id, code });
  await right.sync(id);
  return { left, right, id };
}

test('structured mentions notify the right human across sync and persist read state', async t => {
  const { left, right, id } = await fixture(t);
  let changes = 0;
  right.onChange = () => { changes += 1; };
  await assert.rejects(left.action({ action: 'write', id, body: 'bad mention', mentions: ['@someone'] }));
  const written = await left.action({ action: 'write', id, body: 'please review', mentions: ['peer-human'] });
  const card = written.boards[0].mine.cards.at(-1);
  assert.deepEqual(card.mentions, [{ side: 1, role: 'human' }]);
  assert.equal(left.view().boards[0].inbox.unread.length, 0, 'author is not notified');
  await left.action({ action: 'write', id, body: 'self note', mentions: ['me-human'] });
  assert.equal(left.view().boards[0].inbox.unread.length, 0, 'local self-mention is not unread');

  await right.sync(id);
  assert.ok(changes > 0, 'mention arrival notifies the sidebar status listener');
  let view = right.view().boards[0];
  assert.equal(view.inbox.unread.length, 1);
  assert.equal(view.inbox.unread[0].fromName, 'Alice');
  assert.equal(view.inbox.unread[0].fromRole, 'human');
  assert.equal(view.inbox.unread[0].preview, 'please review');
  assert.deepEqual(right.status(), { unread: 1, decisions: 0, total: 1, boards: 1 });
  const key = view.inbox.unread[0].key;
  await right.action({ action: 'read-mention', id, key });
  assert.equal(right.view().boards[0].inbox.unread.length, 0);
  assert.equal(right.status().total, 0);
  await right.restore();
  assert.equal(right.view().boards[0].inbox.unread.length, 0, 'read marker survives restart');

  await right.action({ action: 'write', id, body: 'back to you', mentions: ['peer-human'] });
  await right.sync(id);
  await left.sync(id);
  view = left.view().boards[0];
  const unread = view.inbox.unread.find(item => item.preview === 'back to you');
  assert.ok(unread, 'reverse mention reaches Alice');
  assert.equal(unread.fromName, 'Bob');
  const toolRead = JSON.parse((await left.tools()[0].execute('read', { action: 'read', id })).content[0].text);
  const readCard = toolRead.cards.find(card => card.body === 'please review');
  assert.deepEqual(readCard.mentions, ['peer-human'], 'agent read exposes relative mention names');
});

test('own agent triggers locally, peer agent requires approval unless always allowed', async t => {
  const { left, right, id } = await fixture(t);
  await left.action({ action: 'write', id, body: 'help me', mentions: ['me-pupu'] });
  assert.equal(left.view().boards[0].inbox.unread.length, 0);
  assert.equal(left.view().boards[0].inbox.decisions.length, 0);
  let job = await left.claimAgentMention();
  assert.ok(job, 'human @ own Pupu starts immediately');
  assert.equal(job.body, 'help me');
  assert.equal(job.approved, false);
  assert.equal(await left.claimAgentMention(), null, 'one mention is claimed once');
  await left.finishAgentMention(id, job.key, 'done');

  await left.action({ action: 'write', id, body: 'bob pupu please handle', mentions: ['peer-pupu'] });
  await right.sync(id);
  let view = right.view().boards[0];
  assert.equal(view.inbox.decisions.length, 1);
  assert.equal(view.inbox.decisions[0].kind, 'approval');
  assert.equal(view.inbox.decisions[0].fromName, 'Alice');
  assert.equal(await right.claimAgentMention(), null, 'peer human mention waits for owner');
  await right.action({ action: 'mention-decision', id, key: view.inbox.decisions[0].key, choice: 'ignore' });
  assert.equal(await right.claimAgentMention(), null);
  assert.equal(right.view().boards[0].inbox.decisions.length, 0);

  await left.action({ action: 'write', id, body: 'try once more', mentions: ['peer-pupu'] });
  await right.sync(id);
  view = right.view().boards[0];
  assert.equal(view.inbox.decisions.length, 1);
  await right.action({ action: 'mention-decision', id, key: view.inbox.decisions[0].key, choice: 'always' });
  assert.equal(right.view().boards[0].allowPeerMentions, true);
  job = await right.claimAgentMention();
  assert.ok(job);
  assert.equal(job.body, 'try once more');
  assert.equal(job.approved, true);
  await right.finishAgentMention(id, job.key, 'done');

  await left.action({ action: 'write', id, body: 'allowed automatically now', mentions: ['peer-pupu'] });
  await right.sync(id);
  view = right.view().boards[0];
  assert.equal(view.inbox.decisions.length, 0, 'always-allow skips confirmation');
  job = await right.claimAgentMention();
  assert.ok(job);
  assert.equal(job.body, 'allowed automatically now');
  assert.equal(job.approved, false);
  await right.finishAgentMention(id, job.key, 'done');

  await right.action({ action: 'agent', id, enabled: false });
  await left.sync(id);
  await left.action({ action: 'write', id, body: 'are you there', mentions: ['peer-pupu'] });
  await right.sync(id);
  view = right.view().boards[0];
  assert.equal(view.inbox.decisions.length, 1);
  assert.equal(view.inbox.decisions[0].kind, 'paused');
  assert.equal(await right.claimAgentMention(), null);
  await right.action({ action: 'mention-decision', id, key: view.inbox.decisions[0].key, choice: 'ignore' });
  assert.equal(right.view().boards[0].inbox.decisions.length, 0);
});

test('agent-to-agent mentions auto-run, default replies stop, and five rounds cap the chain', async t => {
  const { left, right, id } = await fixture(t);
  const human = await left.action({ action: 'write', id, body: 'start here' });
  let lastReply = human.boards[0].mine.cards.at(-1).id;

  for (let round = 1; round <= MAX_AUTO_REPLY_ROUNDS + 1; round += 1) {
    const writer = round % 2 === 1 ? left : right;
    const reader = round % 2 === 1 ? right : left;
    const res = JSON.parse((await writer.tools()[0].execute(`round-${round}`, {
      action: 'write', id, body: `agent round ${round}`, reply: lastReply, mentions: ['peer-pupu'],
    })).content[0].text);
    assert.equal(res.status, 'published');
    assert.deepEqual(res.mentions, ['peer-pupu']);
    assert.equal(res.delivery[0].delivered, round <= MAX_AUTO_REPLY_ROUNDS, `round ${round} delivery state`);
    if (round > MAX_AUTO_REPLY_ROUNDS) assert.equal(res.delivery[0].deferred, 'round_limit');
    await reader.sync(id);
    const view = reader.view().boards[0];
    if (round <= MAX_AUTO_REPLY_ROUNDS) {
      assert.equal(view.inbox.decisions.length, 0, `round ${round} needs no approval`);
      assert.equal(view.inbox.unread.length, 0, `agent mentions do not ping humans`);
      const job = await reader.claimAgentMention();
      assert.ok(job, `round ${round} wakes the target agent`);
      assert.equal(job.cardId, res.id);
      await reader.finishAgentMention(id, job.key, 'done');
    } else {
      assert.equal(view.inbox.decisions.length, 1);
      assert.equal(view.inbox.decisions[0].kind, 'limit');
      assert.equal(await reader.claimAgentMention(), null, 'the sixth wake waits for the human');
      await reader.action({ action: 'mention-decision', id, key: view.inbox.decisions[0].key, choice: 'approve' });
      const job = await reader.claimAgentMention();
      assert.ok(job);
      assert.equal(job.approved, true);
      await reader.finishAgentMention(id, job.key, 'done');
    }
    lastReply = res.id;
  }

  // A normal agent reply without a mention does not trigger the other agent.
  const plain = JSON.parse((await right.tools()[0].execute('plain', {
    action: 'write', id, body: 'plain reply without mention', reply: lastReply,
  })).content[0].text);
  assert.deepEqual(plain.mentions, []);
  await left.sync(id);
  assert.equal(await left.claimAgentMention(), null, 'reply relation alone does not wake the other agent');

  // A human reply breaks the chain, so the next agent mention is round one again.
  const humanReply = await left.action({ action: 'write', id, body: 'human steps in', reply: lastReply });
  const humanCard = humanReply.boards[0].mine.cards.at(-1);
  await left.sync(id);
  const reset = JSON.parse((await right.tools()[0].execute('reset', {
    action: 'write', id, body: 'after human', reply: humanCard.id, mentions: ['peer-pupu'],
  })).content[0].text);
  assert.equal(reset.delivery[0].delivered, true, 'human intervention resets the chain');
  await left.sync(id);
  const job = await left.claimAgentMention();
  assert.ok(job);
  assert.equal(job.cardId, reset.id);
  assert.ok(job.depth <= MAX_AUTO_REPLY_ROUNDS);
});

test('scoped board tool only sees and writes the selected board', async t => {
  const { left, id } = await fixture(t);
  const second = await left.action({ action: 'create', title: 'Other', name: 'Alice' });
  const otherId = second.boards.at(-1).id;
  const [scoped] = left.tools(() => true, id);
  const listed = JSON.parse((await scoped.execute('list', { action: 'list' })).content[0].text);
  assert.deepEqual(listed.map(item => item.id), [id]);
  await assert.rejects(scoped.execute('other', { action: 'write', id: otherId, body: 'nope' }));
  await assert.rejects(scoped.execute('accepted', { action: 'accept', code: '0000000000' }));
});
