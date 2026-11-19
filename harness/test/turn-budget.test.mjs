import assert from 'node:assert/strict';
import test from 'node:test';
import { OLD_TOOL_KEEP_CHARS, SINGLE_TOOL_KEEP_CHARS, fitMessages, messagesChars, squeezeText } from '../turn-budget.mjs';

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
  // 尾比头留得多：测试摘要、报错通常都在最后。
  const heads = text.split('HEAD').length - 1;
  const tails = text.split('TAIL').length - 1;
  assert.ok(tails > heads, `尾部应当比头部留得多：${heads} vs ${tails}`);
});

test('the oldest tool output is squeezed first, the newest survives', () => {
  const messages = [user('开始'), tool(filler(9_000, 'a')), tool(filler(9_000, 'b')), tool(filler(9_000, 'c'))];
  // 预算刚好装不下三条，只够牺牲最旧的一条。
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
  // 压到只剩一句说明也仍然保留结构：不删消息，不改角色。
  assert.equal(fitted.messages.length, 2);
  assert.equal(fitted.messages[0].role, 'toolResult');
  assert.ok(fitted.after < fitted.before);
});

test('this turn keeps more of its own tool output than older turns do', () => {
  const text = n => String(n).padEnd(5000, 'y');
  // 上一轮：两条小输出；这一轮：十几条。先压上一轮，压不出多少再动这一轮的，
  // 但这一轮的块也不能只剩 600——那装不下一个文件的开头。
  const messages = [
    { role: 'user', content: [{ type: 'text', text: text('u1') }] },
    { role: 'toolResult', content: [{ type: 'text', text: text('old-1') }] },
    { role: 'toolResult', content: [{ type: 'text', text: text('old-2') }] },
    { role: 'user', content: [{ type: 'text', text: text('u2') }] },
    ...Array.from({ length: 20 }, (_, i) => ({ role: 'toolResult', content: [{ type: 'text', text: text(`new-${i}`) }] })),
  ];
  const result = fitMessages(messages);
  const tools = result.messages.filter(m => m.role === 'toolResult').map(m => m.content[0].text.length);
  const older = tools.slice(0, 2);
  const current = tools.slice(2);
  assert.ok(older.every(n => n < 1000), `older turns shrink to one line, got ${older}`);
  // 这一轮里被压的，长度应在 2000 上下，而不是 600。
  const squeezedThisTurn = current.filter(n => n < 5000);
  assert.ok(squeezedThisTurn.length > 0, 'this turn should still be squeezed at some point');
  assert.ok(squeezedThisTurn.every(n => n > 1500), `this turn keeps 2000, got ${squeezedThisTurn}`);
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
