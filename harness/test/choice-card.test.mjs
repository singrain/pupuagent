import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppStore } from '../store.mjs';
import { PiEngine } from '../agent/pi-engine.mjs';
import { SessionHistory } from '../store/history.mjs';

async function area(t) {
  const root = await mkdtemp(join(tmpdir(), 'pupu-choice-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  await mkdir(app);
  const store = new AppStore(app);
  await store.init();
  return { root, store, engine: new PiEngine(store) };
}

// A manager stand-in: appendCustomEntry is the only thing the tool touches.
function recorder() {
  const entries = [];
  return {
    entries,
    getBranch: () => entries,
    getSessionId: () => 'session-choice',
    appendCustomEntry: (customType, data) =>
      entries.push({ type: 'custom', customType, data, id: `e${entries.length}`,
        timestamp: new Date().toISOString() }),
  };
}

test('ask_choice records the question as a custom entry, not as prose', async t => {
  const { engine: pi } = await area(t);
  const session = recorder();
  const [tool] = pi.choiceTools({ manager: session });
  assert.equal(tool.name, 'ask_choice');

  const result = await tool.execute('call-1', {
    question: '先修哪一个？',
    options: [
      { id: 'A', label: '图片加载慢', hint: '改 SessionManager 缓存' },
      { id: 'B', label: '测试失败' },
    ],
  });

  assert.equal(session.entries.length, 1);
  const [entry] = session.entries;
  assert.equal(entry.customType, 'pupu-choice');
  assert.equal(entry.data.question, '先修哪一个？');
  assert.deepEqual(entry.data.options.map(o => o.id), ['A', 'B']);
  assert.equal(entry.data.options[0].hint, '改 SessionManager 缓存');
  assert.equal(entry.data.allowFreeText, true);
  assert.equal(entry.data.multiSelect, false);
  // The model must wait for the answer instead of asking again.
  assert.match(result.content[0].text, /不要重复提问/);
});

test('ask_choice refuses a question that only has one option', async t => {
  const { engine: pi } = await area(t);
  const session = recorder();
  const [tool] = pi.choiceTools({ manager: session });

  await assert.rejects(
    tool.execute('call-2', { question: '要不要继续？', options: [{ id: 'A', label: '继续' }] }),
    /至少要有两个/,
  );
  assert.equal(session.entries.length, 0, 'a rejected card must not be written');
});

test('ask_choice caps options at three', async t => {
  const { engine: pi } = await area(t);
  const session = recorder();
  const [tool] = pi.choiceTools({ manager: session });

  // The schema already limits this; the slice keeps a misbehaving caller honest.
  await tool.execute('call-3', {
    question: '选一个',
    options: ['A', 'B', 'C', 'D'].map(id => ({ id, label: `选项 ${id}` })),
  });
  assert.equal(session.entries[0].data.options.length, 3);
});

test('ask_choice is absent outside a session', async t => {
  const { engine: pi } = await area(t);
  assert.deepEqual(pi.choiceTools({}), []);
});

async function sessionFile(t, root) {
  const history = new SessionHistory(root);
  const opened = await history.create();
  // create() already round-trips through open(), so the file is on disk by now.
  const { path } = JSON.parse(await readFile(history.activePath, 'utf8'));
  assert.ok(path, 'a created session must have a file');
  return { history, id: opened.id, path };
}

async function appendChoice(path, data) {
  const entry = { type: 'custom', customType: 'pupu-choice', data,
    id: `choice-${Math.random().toString(16).slice(2)}`, timestamp: new Date().toISOString() };
  await appendFile(path, `${JSON.stringify(entry)}\n`);
}

test('history projects a choice card as structured data', async t => {
  const { root } = await area(t);
  const { history, id, path } = await sessionFile(t, root);
  await appendChoice(path, {
    question: '先修哪一个？',
    options: [{ id: 'A', label: '图片加载慢' }, { id: 'B', label: '测试失败', hint: '小改动' }],
    allowFreeText: true,
    multiSelect: false,
  });

  const { messages } = await history.open(id);
  const card = messages.find(m => m.choice);
  assert.ok(card, 'the card must survive projection');
  assert.equal(card.role, 'assistant');
  assert.equal(card.text, '先修哪一个？');
  assert.deepEqual(card.choice.options, [
    { id: 'A', label: '图片加载慢' },
    { id: 'B', label: '测试失败', hint: '小改动' },
  ]);
  assert.equal(card.choice.allowFreeText, true);
  assert.equal(card.choice.multiSelect, false);
});

test('a card with an empty question is not filtered away', async t => {
  const { root } = await area(t);
  const { history, id, path } = await sessionFile(t, root);
  await appendChoice(path, {
    question: '',
    options: [{ id: 'A', label: '好的' }, { id: 'B', label: '算了' }],
  });

  const { messages } = await history.open(id);
  assert.equal(messages.filter(m => m.choice).length, 1);
});
