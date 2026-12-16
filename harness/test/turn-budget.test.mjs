import assert from 'node:assert/strict';
import test from 'node:test';
import { OLD_TOOL_KEEP_CHARS, SINGLE_TOOL_KEEP_CHARS, budgetForContext, fitMessages, keepsForBudget, messagesChars, squeezeText } from '../agent/turn-budget.mjs';

const tool = text => ({ role: 'toolResult', content: [{ type: 'text', text }] });
const user = text => ({ role: 'user', content: [{ type: 'text', text }] });
const assistant = text => ({ role: 'assistant', content: [{ type: 'text', text }] });
const filler = (size, mark = 'x') => mark.repeat(size);

test('a turn that already fits is handed back untouched, same objects', () => {
  const messages = [user('你好'), assistant('在'), tool('exit 0')];
  const fitted = fitMessages(messages, { budget: 10_000 });
  assert.equal(fitted.changed, false);
  assert.equal(fitted.messages, messages);
  assert.equal(fitted.after, fitted.before);
});

test('one oversized tool result keeps its head and tail and says what was left out', () => {
  const body = `${'HEAD'.repeat(2000)}${filler(40_000, 'm')}${'TAIL'.repeat(2000)}`;
  const fitted = fitMessages([user('跑测试'), tool(body)], { budget: 12_000 });
  assert.equal(fitted.changed, true);
  const text = fitted.messages[1].content[0].text;
  assert.ok(text.length < body.length);
  assert.ok(text.startsWith('HEAD'), '头部要留');
  assert.ok(text.endsWith('TAIL'), '尾部要留');
  assert.match(text, /中间省略/);
  // Tail keeps more than head: test summaries and errors are usually at the end.
  const heads = text.split('HEAD').length - 1;
  const tails = text.split('TAIL').length - 1;
  assert.ok(tails > heads, `尾部应当比头部留得多：${heads} vs ${tails}`);
});

test('the oldest tool output is squeezed first, the newest survives', () => {
  const messages = [user('开始'), tool(filler(9_000, 'a')), tool(filler(9_000, 'b')), tool(filler(9_000, 'c'))];
  // Budget fits only two of three; the oldest is sacrificed.
  const fitted = fitMessages(messages, { budget: 26_000 });
  assert.match(fitted.messages[1].content[0].text, /中间省略/);
  assert.equal(fitted.messages[3].content[0].text.length, 9_000);
  assert.ok(fitted.after <= 26_000);
});

test('what the user and I actually said is never rewritten', () => {
  const mine = user('把这段代码看完再改');
  const answer = assistant('好，我先看');
  const body = filler(60_000, 'z');
  const fitted = fitMessages([mine, answer, tool(body)], { budget: 20_000 });
  assert.deepEqual(fitted.messages[0], mine);
  assert.deepEqual(fitted.messages[1], answer);
  assert.ok(fitted.after <= 20_000);
});

test('squeezing an already squeezed turn changes nothing, so prompt caches stay warm', () => {
  const messages = [user('跑测试'), tool(filler(50_000, 'q'))];
  const once = fitMessages(messages, { budget: 10_000 });
  const twice = fitMessages(once.messages, { budget: 10_000 });
  assert.equal(twice.changed, false);
  assert.equal(twice.after, once.after);
});

test('when tool output alone cannot fit, it says so instead of pretending', () => {
  const messages = [tool(filler(30_000, 'a')), tool(filler(30_000, 'b'))];
  const fitted = fitMessages(messages, { budget: 500 });
  assert.equal(fitted.oversize, true);
  // Even squeezed to a note, structure stays: no message or role removed.
  assert.equal(fitted.messages.length, 2);
  assert.equal(fitted.messages[0].role, 'toolResult');
  assert.ok(fitted.after < fitted.before);
});

test('this turn keeps more of its own tool output than older turns do', () => {
  const text = n => String(n).padEnd(5000, 'y');
  // Last turn: two small outputs; this turn: a dozen. Squeeze the last turn first,
  // but this turn's block can't drop to 600 — a file head wouldn't fit.
  const messages = [
    { role: 'user', content: [{ type: 'text', text: text('u1') }] },
    { role: 'toolResult', content: [{ type: 'text', text: text('old-1') }] },
    { role: 'toolResult', content: [{ type: 'text', text: text('old-2') }] },
    { role: 'user', content: [{ type: 'text', text: text('u2') }] },
    ...Array.from({ length: 20 }, (_, i) => ({ role: 'toolResult', content: [{ type: 'text', text: text(`new-${i}`) }] })),
  ];
  // Use a 20k budget for this rule: the default already fits the whole turn.
  const result = fitMessages(messages, { budget: 20_000 });
  const tools = result.messages.filter(m => m.role === 'toolResult').map(m => m.content[0].text.length);
  const older = tools.slice(0, 2);
  const current = tools.slice(2);
  assert.ok(older.every(n => n < 1600), `older turns keep only 1400, got ${older}`);
  // Squeezed ones in this turn keep 4000, not one line.
  const squeezedThisTurn = current.filter(n => n < 5000);
  assert.ok(squeezedThisTurn.length > 0, 'this turn should still be squeezed at some point');
  assert.ok(squeezedThisTurn.every(n => n > 2000), `this turn keeps 4000, got ${squeezedThisTurn}`);
  assert.deepEqual(current.slice(-2), [5000, 5000]);
});

test('an empty or malformed transcript does not throw', () => {
  assert.equal(messagesChars(null), 0);
  assert.equal(fitMessages(undefined).after, 0);
  assert.equal(squeezeText('short').removed, 0);
  const odd = [{ role: 'toolResult', content: 'plain string' }, { role: 'user' }];
  assert.equal(fitMessages(odd, { budget: 1 }).changed, false);
});

test('the kept lengths are the ones the copy promises', () => {
  const squeezed = squeezeText(filler(100_000, 'k'), SINGLE_TOOL_KEEP_CHARS);
  assert.equal(squeezed.removed, 100_000 - SINGLE_TOOL_KEEP_CHARS);
  assert.ok(squeezed.text.length >= SINGLE_TOOL_KEEP_CHARS);
  const small = squeezeText(filler(OLD_TOOL_KEEP_CHARS, 'k'), OLD_TOOL_KEEP_CHARS);
  assert.equal(small.removed, 0);
});

test('a whole 1500-line file survives the turn that read it', () => {
  // A 1500-line dart file is ~70k chars: it is what I am editing, don't cut it in half.
  const body = filler(70_000, 'f');
  const fitted = fitMessages([user('完整读这个文件，然后改三处'), tool(body)]);
  assert.equal(fitted.changed, false);
  assert.equal(fitted.messages[1].content[0].text.length, 70_000);
});

test('reading six files at once keeps six bodies, not six heads and tails', () => {
  const messages = [user('把这个模块的六个文件都读完再动手')];
  for (let index = 0; index < 6; index += 1) messages.push(tool(filler(70_000, String(index))));
  const fitted = fitMessages(messages);
  const sizes = fitted.messages.filter(m => m.role === 'toolResult').map(m => m.content[0].text.length);
  assert.ok(sizes.every(n => n >= 60_000), `每份至少要留 6 万字符，实际 ${sizes}`);
});

test('the budget follows the window instead of a fixed number', () => {
  assert.equal(budgetForContext(1_048_576), 300_000);
  assert.equal(budgetForContext(128_000), 38_400);
  assert.equal(budgetForContext(0), 300_000);
  assert.equal(budgetForContext(undefined), 300_000);
  const keeps = keepsForBudget(budgetForContext(128_000));
  assert.ok(keeps.single < SINGLE_TOOL_KEEP_CHARS && keeps.single >= 8_000, `single ${keeps.single}`);
  assert.ok(keeps.old < OLD_TOOL_KEEP_CHARS && keeps.old >= 600, `old ${keeps.old}`);
});
