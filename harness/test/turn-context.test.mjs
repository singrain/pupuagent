import test from 'node:test';
import assert from 'node:assert/strict';
import { CONTEXT_CLOSE, CONTEXT_OPEN, stripTurnContext } from '../agent/turn-context.mjs';

// The block exists so the request prefix stays cacheable. If it ever leaks into the chat reader the
// user sees a wall of machine text under their own message, so the strip has to be exact.

test('strips the internal block and keeps what the user actually wrote', () => {
  const text = `看看这个文件\n\n${CONTEXT_OPEN}\n本轮内部上下文，不是用户发言。\n当前时间：2026-11-07T11:59:51.889Z\n${CONTEXT_CLOSE}`;
  assert.equal(stripTurnContext(text), '看看这个文件');
});

test('strips a block that sits between the message and an attachment', () => {
  const text = `看看\n\n${CONTEXT_OPEN}\n内部\n${CONTEXT_CLOSE}\n\n--- 附件 ---\n正文`;
  assert.equal(stripTurnContext(text), '看看\n\n--- 附件 ---\n正文');
});

test('leaves text without a marker untouched', () => {
  const text = '普通消息，没有任何标记。';
  assert.equal(stripTurnContext(text), text);
});

test('does not swallow a message that merely mentions the marker', () => {
  const text = `说到了 ${CONTEXT_OPEN} 这个词，但没有结束标记。`;
  assert.equal(stripTurnContext(text), text);
});

test('handles empty and undefined input', () => {
  assert.equal(stripTurnContext(''), '');
  assert.equal(stripTurnContext(undefined), '');
});
