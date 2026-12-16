import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripEchoedPrompt, resolveTurnText, sanitizeAssistantText } from '../agent/pi-engine.mjs';

/// Models sometimes echo an injected system prompt as the reply.
///
/// Seen three times: a <system> self-check block of thousands of words, and its
/// own asides. Guards: leading echo removed, mid-sentence <system> untouched,
/// empty after strip doesn't fabricate content.
///

test('开头的 system 块被剥掉，后面的正常回答保留', () => {
  const text = '<system>Your previous response contained issues.</system>\n\n确实是我错了，这就改。';
  assert.equal(stripEchoedPrompt(text), '确实是我错了，这就改。');
});

test('前面有空白也能认出来', () => {
  const text = '\n\n   <system>x</system>\n答案在这。';
  assert.equal(stripEchoedPrompt(text), '答案在这。');
});

test('句子中间的 system 不动——那是正常讨论的一部分', () => {
  const text = '这个 `<system>` 标签是模型自己写出来的，不是我们注入的。';
  assert.equal(stripEchoedPrompt(text), text);
});

test('没有闭合标签就不动，避免把没写完的话删掉', () => {
  const text = '<system>没有闭合的半句话';
  assert.equal(stripEchoedPrompt(text), text);
});

test('整条都是回显时剥完是空串，不编造内容', () => {
  const text = '<system>整段都是指令</system>';
  assert.equal(stripEchoedPrompt(text), '');
});

test('没有 system 的普通回复原样返回', () => {
  const text = '好的，改完了。';
  assert.equal(stripEchoedPrompt(text), text);
});

test('空输入不炸', () => {
  assert.equal(stripEchoedPrompt(''), '');
  assert.equal(stripEchoedPrompt(null), null);
});

test('resolveTurnText 走的是剥过的文本', () => {
  const text = resolveTurnText({
    finalText: '<system>回显的指令</system>\n\n真正的回答。',
  });
  assert.equal(text, '真正的回答。');
});

test('剥完为空时 resolveTurnText 会退到下一个来源', () => {
  // A reply that is all echo says nothing: fall back to settled text.
  const text = resolveTurnText({
    finalText: '<system>全是回显</system>',
    lastSettledText: '上一段能用的回答',
  });
  assert.equal(text, '上一段能用的回答');
});

// ---- Special tokens ----
//
// DeepSeek tokenizer markers leaked into replies (<|begin_of_sentence|>):
// encoding residue, no meaning.

test('特殊 token 被删掉', () => {
  const text = '<|begin_of_sentence|>这轮改好了。';
  assert.equal(sanitizeAssistantText(text), '这轮改好了。');
});

test('句子中间的特殊 token 也删', () => {
  const text = '前半句<|end_of_sentence|>后半句';
  assert.equal(sanitizeAssistantText(text), '前半句后半句');
});

test('只有 token 没有正文时返回空，不硬留一个空壳', () => {
  assert.equal(sanitizeAssistantText('<|begin_of_sentence|>').trim(), '');
});

test('token 和 system 回显一起出现时都清掉', () => {
  const text = '<|begin_of_sentence|><system>回显的指令</system>真正的回答。';
  assert.equal(sanitizeAssistantText(text), '真正的回答。');
});

test('正常文本里的尖括号不动——代码和引用里常有', () => {
  const text = '用 `a < b` 判断大小，泛型写 `List<int>`。';
  assert.equal(sanitizeAssistantText(text), text);
});

test('单个竖线不误伤', () => {
  const text = 'a | b | c';
  assert.equal(sanitizeAssistantText(text), text);
});

test('空输入不炸', () => {
  assert.equal(sanitizeAssistantText(''), '');
  assert.equal(sanitizeAssistantText(null), null);
});

test('resolveTurnText 也走同一套清洗', () => {
  const text = resolveTurnText({
    finalText: '<|begin_of_sentence|><system>x</system>回答。',
  });
  assert.equal(text, '回答。');
});
