import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTurnMode } from '../agent/pi-engine.mjs';

// WeChat and remote phone have no switches; a leading #plan / #triple-think is the only
// entry. Start of sentence, once only, and must not eat normal sentences.

test('中文前缀：句首的 #计划 / #三思 变成模式，前缀本身不进正文', () => {
  assert.deepEqual(parseTurnMode('#三思 帮我看看这个方案'), { text: '帮我看看这个方案', plan: false, think: true });
  assert.deepEqual(parseTurnMode('#计划 拆一下要改哪些文件'), { text: '拆一下要改哪些文件', plan: true, think: false });
  // Chinese without a space is recognised too
  assert.deepEqual(parseTurnMode('#三思帮我看看'), { text: '帮我看看', plan: false, think: true });
  // A space between # and the keyword also counts
  assert.deepEqual(parseTurnMode('# 三思 看这个'), { text: '看这个', plan: false, think: true });
});

test('英文别名大小写不敏感', () => {
  assert.deepEqual(parseTurnMode('#THINK why is this slow'), { text: 'why is this slow', plan: false, think: true });
  assert.deepEqual(parseTurnMode('#Plan 拆一下'), { text: '拆一下', plan: true, think: false });
});

test('只认句首：句子中间出现的 #三思 只是聊天内容', () => {
  assert.deepEqual(parseTurnMode('我说过 #三思 不一定更好'), { text: '我说过 #三思 不一定更好', plan: false, think: false });
  assert.deepEqual(parseTurnMode('为什么 #plan 没生效'), { text: '为什么 #plan 没生效', plan: false, think: false });
});

test('没有正文就不算模式，原话照发', () => {
  assert.deepEqual(parseTurnMode('#plan'), { text: '#plan', plan: false, think: false });
  assert.deepEqual(parseTurnMode('#三思   '), { text: '#三思   ', plan: false, think: false });
});

test('英文前缀后面紧跟字母的不算（#thinking 不是 #think）', () => {
  assert.deepEqual(parseTurnMode('#thinking out loud'), { text: '#thinking out loud', plan: false, think: false });
});

test('空值和非字符串不炸', () => {
  for (const input of ['', undefined, null, 42, {}]) {
    const out = parseTurnMode(input);
    assert.equal(out.plan, false);
    assert.equal(out.think, false);
  }
  assert.equal(parseTurnMode(undefined).text, '');
});
