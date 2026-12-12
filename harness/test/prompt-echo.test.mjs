import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripEchoedPrompt, resolveTurnText } from '../agent/pi-engine.mjs';

/// 模型偶尔会把注入的 system 提示当成正文复述出来。
///
/// 实测过三次：一次是自查环节注入的 `<system>Your previous response contained
/// issues...`（三千多字），一次是它自己的内心旁白。用户看到的是一屏没头没尾的
/// 指令文本。
///
/// 这里守的是：开头的回显删干净、句子中间的 `<system>` 不动、删完为空不硬造内容。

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
  // 一条回复整段都是回显，等于什么都没说；这时应该退到 settled 文本。
  const text = resolveTurnText({
    finalText: '<system>全是回显</system>',
    lastSettledText: '上一段能用的回答',
  });
  assert.equal(text, '上一段能用的回答');
});
