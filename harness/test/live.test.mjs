import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLine, parseAll, LineParser, describeCommand } from '../live/commands.mjs';
import { instantCommand, parseChord } from '../live/instant.mjs';
import { assessCommand } from '../live/safety.mjs';
import { thinkingOffParams, streamLive } from '../live/model.mjs';
import { Live } from '../live/live.mjs';
import { liveSystemPrompt, buildLiveContext, voiceSystemPrompt, screenSystemPrompt, buildScreenContext } from '../live/prompt.mjs';
import { normalizeCapabilities, capabilityMode } from '../live/capabilities.mjs';
import { SpeechChunker, ScreenReplyParser, stripMarkdownForSpeech } from '../live/voice-output.mjs';
import { sceneSignature, sameScene, elementLines, sceneChange } from '../live/screen.mjs';
import { cleanOpenTarget, LiveActuator } from '../live/actuator.mjs';
import { PNG } from 'pngjs';
import { estimateMessageTokens } from '../node_modules/@earendil-works/pi-ai/dist/utils/estimate.js';

// --- commands -------------------------------------------------------------

test('parses pointer and keyboard commands', () => {
  assert.deepEqual(parseLine('click 10 20', { width: 100, height: 100 }).command, { verb: 'click', x: 10, y: 20, button: 'left', count: 1 });
  assert.deepEqual(parseLine('click 10 20 right x2', {}).command, { verb: 'click', x: 10, y: 20, button: 'right', count: 2 });
  assert.deepEqual(parseLine('double 5, 6', {}).command, { verb: 'double', x: 5, y: 6 });
  assert.deepEqual(parseLine('click(30, 40)', {}).command, { verb: 'click', x: 30, y: 40, button: 'left', count: 1 });
  assert.deepEqual(parseLine('drag 1 2 3 4', {}).command, { verb: 'drag', fromX: 1, fromY: 2, toX: 3, toY: 4 });
  assert.deepEqual(parseLine('scroll 5 6 0 -120', {}).command, { verb: 'scroll', x: 5, y: 6, dx: 0, dy: -120 });
  assert.deepEqual(parseLine('press cmd+shift+t', {}).command, { verb: 'press', keys: ['cmd', 'shift', 't'] });
  assert.deepEqual(parseLine('press return', {}).command, { verb: 'press', keys: ['return'] });
  assert.deepEqual(parseLine('wait 300', {}).command, { verb: 'wait', ms: 300 });
  assert.deepEqual(parseLine('press #12', {}).command, { verb: 'el_press', index: 12 });
  assert.deepEqual(parseLine('type #5 "hello"', {}).command, { verb: 'el_type', index: 5, text: 'hello' });
  assert.deepEqual(parseLine('press cmd+#', {}).error.includes('key'), true);
});

test('quoted strings keep escapes and smart quotes are accepted', () => {
  assert.deepEqual(parseLine('type "hello \\"x\\"\\nline2"', {}).command, { verb: 'type', text: 'hello "x"\nline2' });
  assert.deepEqual(parseLine('- say “你好”', {}).command, { verb: 'say', text: '你好' });
  assert.deepEqual(parseLine('`done "完成了"`', {}).command, { verb: 'done', text: '完成了' });
  assert.equal(parseLine('type "unterminated', {}).error.includes('quoted string'), true);
  assert.equal(parseLine('type "a" trailing', {}).error !== undefined, true);
});

test('rejects bad coordinates and prose is ignored', () => {
  assert.ok(parseLine('click 500 20', { width: 100, height: 100 }).error);
  assert.ok(parseLine('click -1 20', {}).error);
  assert.ok(parseLine('press cmd+bogus', {}).error);
  assert.ok(parseLine('wait 99999', {}).error);
  assert.equal(parseLine('I will click the button now.', {}), null);
  assert.equal(parseLine('```', {}), null);
});

test('LineParser runs each complete line while streaming', () => {
  const parser = new LineParser({ width: 800, height: 600 });
  assert.deepEqual(parser.feed('click 10 20\nsay "hi'), [ { command: { verb: 'click', x: 10, y: 20, button: 'left', count: 1 } } ]);
  const rest = parser.feed('"\ndone "ok"');
  assert.deepEqual(rest.map(item => item.command.verb), ['say']);
  const flushed = parser.flush();
  assert.deepEqual(flushed.map(item => item.command.text), ['ok']);
});

test('LineParser can expose prose lines while parsing commands', () => {
  const parser = new LineParser({ width: 800, height: 600, includeProse: true });
  const items = parser.feed('click 1 2\n好的，我试试。\n');
  assert.equal(items[0].command.verb, 'click');
  assert.equal(items[1].prose, '好的，我试试。');
});

test('drawing and open commands parse', () => {
  assert.deepEqual(parseLine('point 100 200 "Settings"', {}).command, { verb: 'point', x: 100, y: 200, label: 'Settings' });
  assert.deepEqual(parseLine('box 1 2 30 40 "x"', {}).command, { verb: 'box', x: 1, y: 2, w: 30, h: 40, label: 'x' });
  assert.deepEqual(parseLine('circle 50 60 10', {}).command, { verb: 'circle', x: 50, y: 60, r: 10 });
  assert.deepEqual(parseLine('open "Safari"', {}).command, { verb: 'open', target: 'Safari' });
  assert.equal(parseAll('clear\nnote "later"').length, 2);
  assert.equal(describeCommand({ verb: 'click', x: 1, y: 2, button: 'left', count: 1 }), 'click(1,2)');
});

// --- instant commands ------------------------------------------------------

test('instant commands cover common speech without a model', () => {
  assert.equal(instantCommand('往下滚').commands[0].dy > 0, true);
  assert.equal(instantCommand('往上滚一点').commands[0].dy < 0, true);
  assert.equal(instantCommand('往下滚 100').commands[0].dy, 100);
  assert.equal(instantCommand('滚动一屏').name, 'scroll-down');
  assert.deepEqual(instantCommand('下一个标签').commands[0].keys, ['ctrl', 'tab']);
  assert.deepEqual(instantCommand('放大').commands[0].keys, ['cmd', '=']);
  assert.deepEqual(instantCommand('双击').pointer, { button: 'left', count: 2 });
  assert.deepEqual(instantCommand('输入 你好呀').commands[0], { verb: 'type', text: '你好呀' });
  assert.deepEqual(instantCommand('press cmd+t').commands[0].keys, ['cmd', 't']);
  assert.deepEqual(instantCommand('按 command + shift + t').commands[0].keys, ['cmd', 'shift', 't']);
  assert.equal(instantCommand('打开 Safari').commands[0].target, 'Safari');
  assert.equal(instantCommand('再来一次').repeatScroll, 'half');
  assert.equal(instantCommand('帮我打开设置然后点通用'), null);
  assert.equal(instantCommand('打开 x tab'), null, 'tab switching must go to the planner, not open -a');
  assert.equal(instantCommand('打开 Safari').commands[0].target, 'Safari');
  assert.equal(parseChord('cmd+option+delete').length, 3);
});

// --- safety ---------------------------------------------------------------

test('safety gate confirms irreversible keys and line breaks only', () => {
  assert.equal(assessCommand({ verb: 'click', x: 1, y: 1 }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'type', text: 'hello' }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'type', text: 'hello\nworld' }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'press', keys: ['cmd', 'return'] }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'press', keys: ['cmd', 'delete'] }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'press', keys: ['cmd', 'w'] }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'press', keys: ['return'] }, { lastTyped: true }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'press', keys: ['return'] }, { lastTyped: true, lastTypedText: 'https://www.reddit.com' }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'press', keys: ['return'] }, { lastTyped: true, lastTypedText: 'reddit' }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'press', keys: ['return'] }, { lastTyped: true, lastTypedText: 'see you at 5' }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'press', keys: ['return'] }, { lastTyped: true, lastTypedText: '你好' }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'press', keys: ['return'] }, { lastTyped: false }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'open', target: 'Safari' }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'open', target: 'javascript:alert(1)' }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'type', text: 'https://www.reddit.com\n' }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'type', text: 'hello\n' }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'el_press', index: 3 }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'el_press', index: 3 }, { elementLabel: 'Reddit' }).verdict, 'allow');
  assert.equal(assessCommand({ verb: 'el_press', index: 3 }, { elementLabel: 'Send' }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'el_press', index: 3 }, { elementLabel: '删除' }).verdict, 'confirm');
  assert.equal(assessCommand({ verb: 'el_type', index: 3, text: 'hi\n' }).verdict, 'confirm');
});

test('element lines keep #N compact and hide tokens', () => {
  const lines = elementLines([
    { element_index: 3, element_token: 's1:3', role: 'AXButton', label: 'Reddit — The heart of the internet' },
    { element_index: 7, element_token: 's1:7', role: 'AXTextField', value: 'Search', enabled: false },
  ]);
  assert.deepEqual(lines, ['#3 AXButton "Reddit — The heart of the internet"', '#7 AXTextField value="Search" (disabled)']);
});

// --- model adapter ---------------------------------------------------------

test('chatty open targets and tiny animation changes do not confuse Live', () => {
  assert.equal(cleanOpenTarget('我的Safari'), 'Safari');
  assert.equal(cleanOpenTarget('这个 Safari'), 'Safari');
  assert.equal(cleanOpenTarget('Safari'), 'Safari');

  const paint = (name, draw) => {
    const png = new PNG({ width: 64, height: 40 });
    for (let i = 0; i < png.data.length; i += 4) { png.data[i] = 200; png.data[i + 1] = 200; png.data[i + 2] = 200; png.data[i + 3] = 255; }
    draw(png);
    return { hash: name, signature: sceneSignature(PNG.sync.write(png)) };
  };
  const base = paint('base', () => {});
  const dot = paint('dot', png => {
    for (let y = 0; y < 2; y += 1) for (let x = 0; x < 2; x += 1) {
      const i = (y * 64 + x) * 4;
      png.data[i] = 0; png.data[i + 1] = 0; png.data[i + 2] = 0;
    }
  });
  const page = paint('page', png => {
    for (let y = 0; y < 30; y += 1) for (let x = 0; x < 50; x += 1) {
      const i = (y * 64 + x) * 4;
      png.data[i] = 20; png.data[i + 1] = 20; png.data[i + 2] = 20;
    }
  });
  assert.equal(sameScene(base, dot), true, 'a 2px pulse is the same scene');
  assert.equal(sameScene(base, page), false, 'a different page is a new scene');
  assert.equal(sameScene(base, { hash: 'unrelated', signature: null }), false);
  const changed = sceneChange(
    { hash: 'a', signature: Array.from({ length: 640 }, () => 0) },
    { hash: 'b', signature: Array.from({ length: 640 }, (_, i) => (i < 64 ? 200 : 0)) },
  );
  assert.equal(changed.ratio, 0.1);
  assert.deepEqual(changed.rect, { x: 0, y: 0, w: 32, h: 2 });
});

test('the planner prompt teaches in-app tab switching', () => {
  const prompt = liveSystemPrompt();
  assert.match(prompt, /ctrl\+tab/);
  assert.match(prompt, /ctrl\+shift\+tab/);
  assert.match(prompt, /cmd\+tab switches apps, not tabs/);
});

test('thinking-off params match the provider', () => {
  assert.deepEqual(thinkingOffParams({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }), { thinking: { type: 'disabled' } });
  assert.deepEqual(thinkingOffParams({ baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl' }), { enable_thinking: false });
  assert.deepEqual(thinkingOffParams({ baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'deepseek-v4.1-flash' }), { thinking: { type: 'disabled' } });
  assert.deepEqual(thinkingOffParams({ baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet' }), {});
});

test('streamLive forwards image blocks, system prompt and deltas', async () => {
  const seen = [];
  const engine = {
    async model() { return { provider: 'pupu-custom', id: 'm', baseUrl: 'https://x/v1' }; },
    runtime: {
      streamSimple(model, context, options) {
        seen.push({ context, options });
        return (async function* () {
          yield { type: 'start', partial: {} };
          yield { type: 'text_delta', delta: 'click 1 2\n' };
          yield { type: 'text_delta', delta: 'done "ok"' };
          yield { type: 'done', message: { stopReason: 'stop', usage: { input: 10 } } };
        })();
      },
    },
  };
  const deltas = [];
  const result = await streamLive(engine, { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, 'k', {
    systemPrompt: 'sys', messages: [{ role: 'user', content: 'Task: hi' }],
    images: [{ data: 'AAA', mimeType: 'image/jpeg' }], onDelta: delta => deltas.push(delta),
  });
  assert.equal(result.text, 'click 1 2\ndone "ok"');
  assert.equal(result.stopReason, 'stop');
  assert.equal(deltas.length, 2);
  assert.equal(seen[0].context.systemPrompt, 'sys');
  const blocks = seen[0].context.messages[0].content;
  assert.equal(blocks[0].text, 'Task: hi');
  assert.deepEqual(blocks[1], { type: 'image', data: 'AAA', mimeType: 'image/jpeg' });
  assert.deepEqual(seen[0].options.samplingParams, { thinking: { type: 'disabled' } });
});

// --- orchestrator with fakes -----------------------------------------------

function fakeFrame(seq = 1, hash = 'h1') {
  return { seq, data: 'QUFB', mimeType: 'image/jpeg', width: 1280, height: 800, fullWidth: 2560, fullHeight: 1600, capturedAt: Date.now(), hash };
}

function makeHarness(script, { confirm = true } = {}) {
  const events = [];
  const calls = [];
  const runtimeCalls = [];
  let screenSeq = 1;
  let captures = 0;
  const screen = {
    async start() {}, async close() {},
    async capture() { captures += 1; return fakeFrame(screenSeq, `h${screenSeq}`); },
    async frontWindow() { return null; },
    async accessibility() { return null; },
    async call() { return { content: [{ type: 'text', text: '{"x":100,"y":120}' }], structuredContent: { x: 100, y: 120 } }; },
    async act(name, args) { calls.push({ name, args }); return { content: [{ type: 'text', text: 'ok' }] }; },
  };
  let turn = 0;
  const engine = {
    async model() { return { provider: 'pupu-custom', id: 'm', baseUrl: 'https://x/v1' }; },
    runtime: {
      streamSimple(model, context, options) {
        turn += 1;
        runtimeCalls.push({ context, options, turn });
        const text = script(turn, context.messages[0].content);
        return (async function* () {
          yield { type: 'start', partial: {} };
          for (const line of String(text || '').split('\n')) {
            if (options.signal?.aborted) throw new Error('aborted');
            yield { type: 'text_delta', delta: `${line}\n` };
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          yield { type: 'done', message: { stopReason: 'stop' } };
        })();
      },
    },
  };
  const live = new Live({
    screen, engine,
    emit: event => {
      events.push(event);
      if (confirm && event.live?.kind === 'confirm') {
        setTimeout(() => live.confirm(event.live.id, true), 5);
      }
    },
    getModel: () => ({ config: { baseUrl: 'https://x/v1', provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    actuatorFactory: (scr, onEvent) => ({
      setElementTokens() {},
      async cursor() { return { x: 100, y: 120 }; },
      async execute(cmd, frame) {
        calls.push({ name: 'cmd', cmd, frame: frame ? { width: frame.width, fullWidth: frame.fullWidth } : null });
        onEvent({ type: cmd.verb === 'say' ? 'say' : 'noop', text: cmd.text });
        if (!['say', 'note', 'done', 'wait', 'point', 'box', 'circle', 'arrow', 'highlight', 'clear'].includes(cmd.verb)) screenSeq += 1;
        return { ok: true, text: '' };
      },
    }),
    settleTimeoutMs: 6,
    settlePollMs: 2,
    now: () => Date.now(),
  });
  return { live, events, calls, runtimeCalls, screen, captures: () => captures };
}

const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function startControl(live) {
  await live.start();
  await live.setCapabilities({ control: true });
}

test('Live streams commands and executes each line as it arrives', async () => {
  const { live, events, calls, runtimeCalls } = makeHarness(turn => 'click 640 400\nsay "好了"\ndone "完成"');
  await startControl(live);
  const accepted = live.ask('帮我点一下中间那个按钮');
  assert.equal(accepted.accepted, true);
  await tick(120);
  assert.equal(runtimeCalls.length, 1);
  assert.deepEqual(calls.map(c => c.cmd?.verb), ['click', 'say']);
  assert.equal(calls[0].cmd.x, 640);
  assert.equal(calls[0].frame.fullWidth, 2560);
  const kinds = events.map(e => e.live?.kind).filter(Boolean);
  assert.ok(kinds.includes('action'));
  assert.ok(kinds.includes('say'));
  assert.ok(kinds.includes('done'));
  assert.equal(live.phase, 'listening');
  await live.stop();
});

test('Live traces utterance, planner text and action outcomes for diagnosis', async () => {
  const traces = [];
  const { live, calls } = makeHarness(() => 'click 640 400\ndone "完成"');
  live.onTrace = entry => traces.push(entry);
  await startControl(live);
  live.ask('帮我点一下中间那个按钮', { source: 'voice' });
  await tick(120);
  const types = traces.map(entry => entry.type);
  assert.ok(types.includes('utterance'));
  assert.ok(types.includes('turn'));
  assert.ok(types.includes('planner'));
  assert.ok(types.includes('action'));
  const planner = traces.find(entry => entry.type === 'planner');
  assert.match(planner.text, /click 640 400/);
  const utterance = traces.find(entry => entry.type === 'utterance');
  assert.equal(utterance.source, 'voice');
  assert.equal(utterance.text, '帮我点一下中间那个按钮');
  assert.deepEqual(calls.map(c => c.cmd?.verb), ['click']);
  await live.stop();
});

test('Live answers without acting stop after one turn', async () => {
  const { live, calls, runtimeCalls } = makeHarness(() => 'say "这是设置页"\npoint 100 200 "设置"\ndone "完成"');
  await startControl(live);
  live.ask('这个页面是什么');
  await tick(120);
  assert.equal(runtimeCalls.length, 1);
  assert.deepEqual(calls.map(c => c.cmd?.verb), ['say', 'point']);
  await live.stop();
});

test('Live runs instant commands with no model call', async () => {
  const { live, calls, runtimeCalls } = makeHarness(() => 'done "never"');
  await startControl(live);
  live.ask('往下滚');
  await tick(80);
  assert.equal(runtimeCalls.length, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd.verb, 'scroll');
  assert.equal(calls[0].cmd.dy > 0, true);
  await live.stop();
});

test('a capture permission failure tells the UI to stop instead of retrying forever', async () => {
  const events = [];
  const screen = {
    async start() {}, async close() {},
    async capture() { throw new Error('LIVE_CAPTURE_FAILED: Desktop screenshot failed: screencapture failed'); },
    async frontWindow() { return null; }, async accessibility() { return null; },
    async call() { return {}; }, async act() { return {}; },
  };
  const engine = { async model() { return { provider: 'p', id: 'm' }; }, runtime: { streamSimple() { throw new Error('should not call the model'); } } };
  const live = new Live({ screen, engine, emit: event => events.push(event), getModel: () => ({ config: { provider: 'p', model: 'm' }, key: 'k' }), actuatorFactory: () => ({ async execute() { return { ok: true }; }, async cursor() { return null; } }) });
  await startControl(live);
  live.ask('帮我点一下中间那个按钮');
  await tick(80);
  const notice = events.find(event => event.live?.kind === 'notice');
  assert.ok(notice);
  assert.equal(notice.live.code, 'LIVE_PERMISSION');
  assert.match(notice.live.text, /屏幕录制/);
  await live.stop();
});

test('a confirm is required before a send shortcut', async () => {
  const { live, calls } = makeHarness(() => 'type "hello"\npress cmd+return\ndone "ok"');
  await startControl(live);
  live.ask('帮我发出去');
  await tick(150);
  assert.deepEqual(calls.map(c => c.cmd?.verb), ['type', 'press']);
  await live.stop();
});

test('a refused confirm stops the task before executing', async () => {
  const events = [];
  const calls = [];
  const screen = { async start() {}, async close() {}, async capture() { return fakeFrame(); }, async frontWindow() { return null; }, async accessibility() { return null; }, async call() { return { structuredContent: { x: 1, y: 2 } }; }, async act(name, args) { calls.push(name); return {}; } };
  const engine = { async model() { return { provider: 'p', id: 'm' }; }, runtime: { streamSimple() { return (async function* () { yield { type: 'start', partial: {} }; yield { type: 'text_delta', delta: 'press cmd+return\ndone' }; yield { type: 'done', message: { stopReason: 'stop' } }; })(); } } };
  const live = new Live({ screen, engine, emit: e => { events.push(e); if (e.live?.kind === 'confirm') setTimeout(() => live.confirm(e.live.id, false), 5); }, getModel: () => ({ config: { provider: 'p', model: 'm' }, key: 'k' }), actuatorFactory: () => ({ async execute(cmd) { calls.push(cmd.verb); return { ok: true }; }, async cursor() { return null; } }) });
  await startControl(live);
  live.ask('按一下发送');
  await tick(100);
  assert.deepEqual(calls, []);
  assert.equal(live.phase, 'listening');
  assert.ok(events.some(e => e.live?.kind === 'confirm_resolved' && e.live.approved === false));
  await live.stop();
});

test('a new utterance interrupts the model request and its late commands never run', async () => {
  const order = [];
  let turn = 0;
  const screen = { async start() {}, async close() {}, async capture() { return fakeFrame(); }, async frontWindow() { return null; }, async accessibility() { return null; }, async call() { return { structuredContent: {} }; }, async act() { return {}; } };
  const engine = {
    async model() { return { provider: 'p', id: 'm' }; },
    runtime: {
      streamSimple(model, context, options) {
        const my = ++turn;
        const task = context.messages[0].content;
        return (async function* () {
          yield { type: 'start', partial: {} };
          for (let i = 0; i < 12; i += 1) {
            if (options.signal?.aborted) return;
            const delta = my === 1 ? `click ${i} 1\n` : `click ${i} 2\n`;
            yield { type: 'text_delta', delta };
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          yield { type: 'done', message: { stopReason: 'stop' } };
          void task;
        })();
      },
    },
  };
  const live = new Live({
    screen, engine, emit: () => {}, getModel: () => ({ config: { provider: 'p', model: 'm' }, key: 'k' }),
    actuatorFactory: (scr, onEvent) => ({
      async cursor() { return { x: 1, y: 1 }; },
      async execute(cmd, frame, signal) { order.push(cmd.y); void signal; void frame; onEvent({ type: 'noop' }); return { ok: true }; },
    }),
  });
  await startControl(live);
  live.ask('第一个任务');
  await tick(60);
  live.ask('第二个任务');
  const before = order.length;
  await tick(500);
  assert.equal(order.length > before, true);
  // Commands from the first request (y == 1) must never arrive after the interruption.
  assert.equal(order.slice(before).every(y => y === 2), true);
  await live.stop();
});

test('voice stop words stop the running task without another model call', async () => {
  const events = [];
  let runtimeCalls = 0;
  const screen = {
    async start() {}, async close() {},
    async capture() { return fakeFrame(); },
    async frontWindow() { return null; }, async accessibility() { return null; },
    async call() { return {}; }, async act() { return {}; },
  };
  const engine = {
    async model() { return { provider: 'p', id: 'm' }; },
    runtime: {
      streamSimple(model, context, options) {
        runtimeCalls += 1;
        return (async function* () {
          yield { type: 'start', partial: {} };
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 5000);
            options.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); }, { once: true });
          });
          yield { type: 'text_delta', delta: 'say "too late"\n' };
          yield { type: 'done', message: { stopReason: 'stop' } };
        })();
      },
    },
  };
  const live = new Live({
    screen, engine, emit: event => events.push(event),
    getModel: () => ({ config: { provider: 'p', model: 'm' }, key: 'k' }),
    actuatorFactory: () => ({ setElementTokens() {}, async cursor() { return null; }, async execute() { return { ok: true, text: '' }; } }),
    onTrace: () => {},
  });
  await live.start();
  live.ask('帮我点一下中间那个按钮');
  await tick(40);
  assert.equal(runtimeCalls, 1);
  const result = live.ask('停');
  assert.equal(result.stop, true);
  assert.equal(live.phase, 'listening');
  assert.ok(events.some(event => event.live?.kind === 'say' && /停了/.test(event.live.text)));
  assert.equal(runtimeCalls, 1);
  await live.stop();
});

test('a spoken yes answers the pending confirmation instead of starting a new task', async () => {
  const { live, calls, runtimeCalls, events } = makeHarness(turn => (turn === 1 ? 'press cmd+return' : 'done "ok"'), { confirm: false });
  await startControl(live);
  live.ask('发送吧');
  await tick(60);
  const confirm = events.find(event => event.live?.kind === 'confirm');
  assert.ok(confirm);
  assert.equal(calls.length, 0);
  const answer = live.ask('允许');
  assert.equal(answer.confirm, true);
  await tick(120);
  assert.deepEqual(calls.map(c => c.cmd?.verb), ['press']);
  assert.equal(runtimeCalls.length, 2);
  await live.stop();
});

test('window capture uses window-scoped actions and keeps elements from the same snapshot', async () => {
  const calls = [];
  const quietCalls = [];
  let seq = 0;
  const baseSignature = Array.from({ length: 640 }, () => 180);
  const changedSignature = Array.from({ length: 640 }, () => 20);
  const frameFor = () => ({
    seq: ++seq, data: 'QUFB', mimeType: 'image/jpeg', width: 640, height: 480,
    fullWidth: 1280, fullHeight: 960, hash: `h${seq}`, signature: baseSignature,
    capturedAt: Date.now(), scope: 'window', pid: 42, windowId: 7,
    windowBounds: { x: 100, y: 50, width: 800, height: 600 },
    elements: {
      text: '#3 AXButton "Reddit"',
      lines: ['#3 AXButton "Reddit"'],
      elements: [{ element_index: 3, element_token: 's1:3', role: 'AXButton', label: 'Reddit' }],
    },
  });
  let treeReads = 0;
  const screen = {
    async start() {}, async close() {},
    async capture() { throw new Error('desktop capture must not be used'); },
    async frontWindow() { return { pid: 42, windowId: 7, app: 'Safari', title: 'Reddit' }; },
    async captureWindow(window, { tree = true } = {}) {
      if (!tree) {
        quietCalls.push(window.windowId);
        seq += 1;
        return {
          ...frameFor(), hash: `quiet${seq}`, signature: changedSignature, elements: null,
        };
      }
      treeReads += 1;
      return frameFor();
    },
    async accessibility() { return null; },
    async call(name, args) { calls.push({ name, args }); return { content: [{ type: 'text', text: 'ok' }] }; },
    async act(name, args) { calls.push({ name, args, desktop: true }); return { content: [{ type: 'text', text: 'ok' }] }; },
  };
  let turn = 0;
  const engine = {
    async model() { return { provider: 'pupu-custom', id: 'm', baseUrl: 'https://x/v1' }; },
    runtime: {
      streamSimple() {
        turn += 1;
        const text = turn === 1 ? 'click 100 200\ndone "ok"' : 'say "x"\n';
        return (async function* () {
          yield { type: 'start', partial: {} };
          yield { type: 'text_delta', delta: text };
          yield { type: 'done', message: { stopReason: 'stop' } };
        })();
      },
    },
  };
  const live = new Live({
    screen, engine, emit: () => {},
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    settleTimeoutMs: 20, settlePollMs: 2, replanPollMs: 5,
  });
  await startControl(live);
  live.ask('点一下标题');
  await tick(120);
  const click = calls.find(call => call.name === 'click');
  assert.ok(click, 'click reached the driver');
  assert.equal(click.args.pid, 42);
  assert.equal(click.args.window_id, 7);
  assert.equal(click.args.x, 200, 'model x scaled to window snapshot px');
  assert.equal(click.args.y, 400, 'model y scaled to window snapshot px');
  assert.equal(click.args.scope, undefined, 'window actions do not fall back to full-desktop scope');
  assert.equal(click.desktop, undefined);
  assert.equal(treeReads, 1);
  assert.equal(quietCalls.length >= 1, true);
  await live.stop();
});

test('a big unexpected screen change while planning triggers a replan', async () => {
  const prompts = [];
  const traces = [];
  const baseSignature = Array.from({ length: 640 }, () => 200);
  const pageSignature = Array.from({ length: 640 }, () => 10);
  let reads = 0;
  const screen = {
    async start() {}, async close() {},
    async capture() { throw new Error('desktop capture must not be used'); },
    async frontWindow() { return { pid: 9, windowId: 4, app: 'Safari', title: 'X' }; },
    async captureWindow(_window, { tree = true } = {}) {
      reads += 1;
      const changed = reads > 1;
      return {
        seq: reads, data: 'QUFB', mimeType: 'image/jpeg', width: 640, height: 480,
        fullWidth: 640, fullHeight: 480, hash: changed ? `p${reads}` : 'base',
        signature: changed ? pageSignature : baseSignature, capturedAt: Date.now(),
        scope: 'window', pid: 9, windowId: 4, windowBounds: { x: 0, y: 0, width: 640, height: 480 },
        elements: tree ? { text: '', lines: [], elements: [] } : null,
      };
    },
    async accessibility() { return null; },
    async call() { return {}; }, async act() { return {}; },
  };
  let turn = 0;
  const engine = {
    async model() { return { provider: 'pupu-custom', id: 'm', baseUrl: 'https://x/v1' }; },
    runtime: {
      streamSimple(model, context, options) {
        turn += 1;
        prompts.push(context.messages[0].content[0].text);
        return (async function* () {
          yield { type: 'start', partial: {} };
          if (turn === 1) {
            for (let i = 0; i < 40; i += 1) {
              if (options.signal?.aborted) return;
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            yield { type: 'text_delta', delta: 'click 10 10\n' };
          } else {
            for (let i = 0; i < 8; i += 1) {
              if (options.signal?.aborted) return;
              await new Promise(resolve => setTimeout(resolve, 5));
            }
            yield { type: 'text_delta', delta: 'say "看到了"\n' };
          }
          yield { type: 'done', message: { stopReason: 'stop' } };
        })();
      },
    },
  };
  const live = new Live({
    screen, engine, emit: () => {}, onTrace: entry => traces.push(entry),
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    maxTurns: 3, settleTimeoutMs: 15, settlePollMs: 2,
    replanPollMs: 5, replanGraceMs: 0, replanChangeRatio: 0.12,
  });
  await startControl(live);
  live.ask('看看那个页面');
  await tick(160);
  assert.equal(turn, 2);
  assert.match(prompts[1], /screen changed on its own/);
  assert.ok(traces.some(entry => entry.type === 'replan'));
  await live.stop();
});

test('context stays bounded (elements, feedback, history)', () => {
  const elements = {
    truncated: true,
    lines: Array.from({ length: 120 }, (_, i) => `#${i} AXButton "row ${i} ${'x'.repeat(200)}"`),
  };
  const out = buildLiveContext({
    task: 't'.repeat(500),
    frame: { width: 1280, height: 800, scope: 'window' },
    elements,
    recent: Array.from({ length: 10 }, () => 'r'.repeat(300)),
    feedback: Array.from({ length: 10 }, () => 'f'.repeat(300)),
    confirmed: Array.from({ length: 20 }, () => 'c'.repeat(200)),
    notes: Array.from({ length: 10 }, () => 'n'.repeat(300)),
    turn: 2, maxTurns: 5,
  });
  assert.match(out, /target app window only/);
  assert.match(out, /\(element list truncated\)/);
  assert.equal(out.split('\n').filter(line => line.startsWith('#')).length <= 60, true);
  assert.equal(out.length < 20000, true);
});

test('pure voice Live answers without capturing the screen and makes no idle calls', async () => {
  const { live, runtimeCalls, captures } = makeHarness(() => '这是设置页，在右上角。\n');
  await live.start();
  assert.equal(live.status().mode, 'voice');
  live.ask('这个页面是什么');
  await tick(100);
  assert.equal(runtimeCalls.length, 1);
  assert.equal(captures(), 0);
  assert.equal(runtimeCalls[0].context.messages.length, 1, 'voice turns carry no screenshot context');
  const before = captures();
  await tick(120);
  assert.equal(captures(), before);
  assert.equal(runtimeCalls.length, 1);
  await live.stop();
});

test('partial voice results only start local scrolls while idle', async () => {
  const { live, calls, runtimeCalls, events } = makeHarness(() => 'say "x"\n');
  await startControl(live);
  const accepted = live.ask('往下滑', { source: 'partial' });
  assert.equal(accepted.accepted, true);
  await tick(40);
  assert.equal(runtimeCalls.length, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd.verb, 'scroll');
  assert.equal(calls[0].cmd.dy > 0, true);
  assert.ok(events.some(event => event.live?.kind === 'input' && event.live.source === 'partial'));
  const merged = live.ask('往下滑。', { source: 'voice' });
  assert.equal(merged.merged, true);
  await tick(20);
  assert.equal(calls.length, 1, 'the final transcript does not scroll twice');
  const rejected = live.ask('打开 Safari', { source: 'partial' });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.reason, 'NOT_EARLY');
  assert.equal(runtimeCalls.length, 0);
  assert.equal(calls.length, 1);
  await live.stop();
});

function deciderEngine({ decision = 'YES', deciderDelayMs = 0, plannerDelayMs = 0 } = {}) {
  const state = { deciderCalls: 0, plannerCalls: 0, plannerPrompts: [] };
  const engine = {
    async model() { return { provider: 'pupu-custom', id: 'm', baseUrl: 'https://x/v1' }; },
    runtime: {
      streamSimple(model, context, options) {
        const system = String(context.systemPrompt || '');
        const isDecider = system.includes('partial speech transcript');
        const content = context.messages[0].content;
        const text = typeof content === 'string' ? content : content[0]?.text || '';
        return (async function* () {
          yield { type: 'start', partial: {} };
          if (isDecider) {
            state.deciderCalls += 1;
            if (deciderDelayMs) {
              for (let i = 0; i < deciderDelayMs / 5; i += 1) {
                if (options.signal?.aborted) return;
                await new Promise(resolve => setTimeout(resolve, 5));
              }
            }
            yield { type: 'text_delta', delta: decision };
          } else {
            state.plannerCalls += 1;
            state.plannerPrompts.push(text);
            if (plannerDelayMs) {
              for (let i = 0; i < plannerDelayMs / 5; i += 1) {
                if (options.signal?.aborted) return;
                await new Promise(resolve => setTimeout(resolve, 5));
              }
            }
            yield { type: 'text_delta', delta: 'say "好的"\n' };
          }
          yield { type: 'done', message: { stopReason: 'stop' } };
        })();
      },
    },
  };
  return { engine, state };
}

function deciderScreen() {
  return {
    async start() {}, async close() {},
    async capture() { return fakeFrame(); },
    async frontWindow() { return null; }, async accessibility() { return null; },
    async call() { return {}; }, async act() { return {}; },
  };
}

test('partial voice decider starts a task early and the final transcript refines it', async () => {
  const events = [];
  const { engine, state } = deciderEngine({ decision: 'YES', plannerDelayMs: 80 });
  const live = new Live({
    screen: deciderScreen(), engine, emit: event => events.push(event),
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    actuatorFactory: () => ({ setElementTokens() {}, async cursor() { return null; }, async execute() { return { ok: true, text: '' }; } }),
    partialDeciderTimeoutMs: 1000,
  });
  await startControl(live);
  const early = live.ask('帮我打开设置', { source: 'partial' });
  assert.equal(early.accepted, true);
  await tick(30);
  assert.equal(state.deciderCalls, 1);
  assert.equal(state.plannerCalls, 1);
  assert.equal(live.phase !== 'listening', true);
  const refined = live.ask('帮我打开系统设置面板', { source: 'voice' });
  assert.equal(refined.refined, true);
  assert.equal(live.task, '帮我打开系统设置面板');
  assert.ok(events.some(event => event.live?.kind === 'refine' && event.live.text === '帮我打开系统设置面板'));
  assert.ok(live.feedback.some(item => item.includes('帮我打开系统设置面板')));
  await tick(120);
  assert.equal(state.plannerCalls, 1, 'the final transcript does not start a second run');
  await live.stop();
});

test('partial voice decider NO waits for the final transcript', async () => {
  const { engine, state } = deciderEngine({ decision: 'NO' });
  const live = new Live({
    screen: deciderScreen(), engine, emit: () => {},
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    actuatorFactory: () => ({ setElementTokens() {}, async cursor() { return null; }, async execute() { return { ok: true, text: '' }; } }),
    partialDeciderTimeoutMs: 1000,
  });
  await startControl(live);
  const early = live.ask('帮我打开设置', { source: 'partial' });
  assert.equal(early.deciding, true);
  await tick(40);
  assert.equal(state.deciderCalls, 1);
  assert.equal(state.plannerCalls, 0);
  assert.equal(live.phase, 'listening');
  await live.stop();
});

test('a final transcript while the partial decider is pending cancels the decider', async () => {
  const { engine, state } = deciderEngine({ decision: 'YES', deciderDelayMs: 80 });
  const live = new Live({
    screen: deciderScreen(), engine, emit: () => {},
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    actuatorFactory: () => ({ setElementTokens() {}, async cursor() { return null; }, async execute() { return { ok: true, text: '' }; } }),
    partialDeciderTimeoutMs: 1000,
  });
  await startControl(live);
  live.ask('帮我打开设置', { source: 'partial' });
  await tick(10);
  assert.equal(state.deciderCalls, 1);
  const final = live.ask('帮我打开设置页面', { source: 'voice' });
  assert.equal(final.accepted, true);
  await tick(150);
  assert.equal(state.plannerCalls, 1);
  assert.equal(live.task, '帮我打开设置页面');
  await live.stop();
});

// --- Pupu Live 2.0 phase 1: capability decoupling -------------------------

function capabilityHarness(script, { screen = true, background = null } = {}) {
  const events = [];
  const actions = [];
  const runtimeCalls = [];
  const screenState = { starts: 0, closes: 0, captures: 0, quiet: 0 };
  const screenObj = screen ? {
    async start() { screenState.starts += 1; },
    async close() { screenState.closes += 1; },
    async capture() { screenState.captures += 1; return fakeFrame(); },
    async frontWindow() { screenState.captures += 1; return null; },
    async accessibility() { return null; },
    async call() { return { structuredContent: { x: 100, y: 120 } }; },
    async act() { return { content: [{ type: 'text', text: 'ok' }] }; },
  } : null;
  let turn = 0;
  const engine = {
    async model() { return { provider: 'pupu-custom', id: 'm', baseUrl: 'https://x/v1' }; },
    runtime: {
      streamSimple(model, context, options) {
        turn += 1;
        runtimeCalls.push({ context, options, turn });
        const text = script(turn, context);
        return (async function* () {
          yield { type: 'start', partial: {} };
          for (const piece of Array.isArray(text) ? text : [text]) {
            if (options.signal?.aborted) throw new Error('aborted');
            yield { type: 'text_delta', delta: piece };
            await new Promise(resolve => setTimeout(resolve, 5));
          }
          yield { type: 'done', message: { stopReason: 'stop' } };
        })();
      },
    },
  };
  const live = new Live({
    screen: screenObj, engine, emit: event => events.push(event), background,
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    actuatorFactory: (_scr, onEvent) => ({
      setElementTokens() {},
      async cursor() { return { x: 100, y: 120 }; },
      async execute(cmd, frame) {
        actions.push({ verb: cmd.verb, frame });
        if (cmd.verb === 'say' || cmd.verb === 'done') onEvent({ type: cmd.verb, text: cmd.text || '' });
        return { ok: true, text: '' };
      },
    }),
    settleTimeoutMs: 6, settlePollMs: 2, now: () => Date.now(),
  });
  return { live, events, actions, runtimeCalls, screenState };
}

test('capability normalization enforces screen before control', () => {
  assert.deepEqual(normalizeCapabilities({ screen: false }), { screen: false, control: false });
  assert.deepEqual(normalizeCapabilities({ control: true }), { screen: true, control: true });
  assert.deepEqual(normalizeCapabilities({ screen: false }, { screen: true, control: true }), { screen: false, control: false });
  assert.deepEqual(normalizeCapabilities({ screen: true }, { screen: true, control: true }), { screen: true, control: true });
  assert.equal(capabilityMode({ screen: false, control: false }), 'voice');
  assert.equal(capabilityMode({ screen: true, control: false }), 'screen');
});

test('pure voice Live starts without touching the screen and streams spoken chunks', async () => {
  const { live, events, actions, runtimeCalls, screenState } = capabilityHarness(() => ['这是第一句回答。', '这是第二句。']);
  await live.start();
  assert.equal(live.status().mode, 'voice');
  assert.equal(screenState.starts, 0);
  live.ask('你好呀');
  await tick(80);
  assert.equal(runtimeCalls.length, 1);
  assert.equal(screenState.starts, 0);
  assert.equal(screenState.captures, 0);
  assert.equal(actions.length, 0);
  const deltas = events.filter(event => event.live?.kind === 'say' && event.live?.delta === true);
  assert.ok(deltas.length >= 2, 'answer is spoken in streaming chunks');
  assert.equal(deltas.map(event => event.live.text).join(''), '这是第一句回答。这是第二句。');
  assert.equal(new Set(deltas.map(event => event.live.streamId)).size, 1);
  assert.equal(runtimeCalls[0].context.systemPrompt, voiceSystemPrompt());
  assert.equal(runtimeCalls[0].context.messages.length, 1);
  await live.stop();
});

test('pure voice never runs computer shortcuts and rejects speculative partial starts', async () => {
  const { live, actions, runtimeCalls } = capabilityHarness(() => '我还在，想聊点什么？');
  await live.start();
  const partial = live.ask('往下滑', { source: 'partial' });
  assert.equal(partial.accepted, false);
  assert.equal(partial.reason, 'NOT_EARLY');
  live.ask('往下滚');
  await tick(60);
  assert.equal(actions.length, 0);
  assert.equal(runtimeCalls.length, 1);
  await live.stop();
});

test('voice conversation keeps context across capability switches without recreating the session', async () => {
  const { live, runtimeCalls, screenState } = capabilityHarness((turn) => turn === 1 ? '记住啦，你叫小明。' : (turn === 2 ? '这是设置页。' : '你刚才说自己叫小明。'));
  await live.start();
  live.ask('我叫小明，请记住');
  await tick(60);
  await live.setCapabilities({ screen: true });
  assert.equal(screenState.starts, 1);
  live.ask('这个页面是什么');
  await tick(80);
  await live.setCapabilities({ screen: false });
  assert.equal(screenState.closes, 1);
  live.ask('我刚才说我叫什么？');
  await tick(80);
  assert.equal(runtimeCalls.length, 3);
  const screenContent = runtimeCalls[1].context.messages.at(-1).content;
  const screenText = typeof screenContent === 'string' ? screenContent
    : screenContent.filter(block => block.type === 'text').map(block => block.text).join('\n');
  assert.match(screenText, /Screen|Screenshot|Accessibility/i);
  const lastMessages = runtimeCalls[2].context.messages;
  assert.ok(lastMessages.some(m => m.role === 'user' && /我叫小明/.test(m.content)));
  const priorAssistant = lastMessages.find(m => m.role === 'assistant');
  assert.ok(priorAssistant, 'assistant history is present');
  assert.ok(Array.isArray(priorAssistant.content), 'assistant history uses content blocks required by the SDK');
  assert.match(priorAssistant.content[0].text, /记住啦/);
  assert.equal(priorAssistant.stopReason, 'stop');
  assert.ok(priorAssistant.usage, 'assistant history carries usage fields for the token estimator');
  assert.ok(estimateMessageTokens(priorAssistant) > 0, 'SDK token estimator accepts the history message');
  const beforeSwitch = live.status();
  assert.equal(beforeSwitch.mode, 'voice');
  await live.stop();
});

test('screen sharing allows overlay pointing but never executes or speaks control commands', async () => {
  const { live, events, actions, runtimeCalls } = capabilityHarness(() => '这是设置页。\npoint 100 200 "设置"\nclick 10 10\n');
  await live.start();
  await live.setCapabilities({ screen: true });
  live.ask('设置在哪');
  await tick(100);
  assert.equal(runtimeCalls.length, 1);
  assert.equal(runtimeCalls[0].context.systemPrompt, screenSystemPrompt());
  assert.ok(Array.isArray(runtimeCalls[0].context.messages.at(-1).content));
  assert.deepEqual(actions.map(action => action.verb), ['point']);
  const spoken = events.filter(event => event.live?.kind === 'say').map(event => event.live.text).join('');
  assert.match(spoken, /这是设置页/);
  assert.ok(!/click|10 10|point/.test(spoken), 'commands and coordinates are never spoken');
  await live.stop();
});

test('computer control turns screen on automatically and turning screen off turns control off', async () => {
  const { live, screenState } = capabilityHarness(() => 'done');
  await live.start();
  await live.setCapabilities({ control: true });
  assert.deepEqual(live.status().capabilities, { screen: true, control: true });
  assert.equal(screenState.starts, 1);
  await live.setCapabilities({ screen: false });
  assert.deepEqual(live.status().capabilities, { screen: false, control: false });
  assert.equal(screenState.closes, 1);
  await live.stop();
});

test('speech chunker and screen parser keep protocol text out of TTS', () => {
  assert.equal(stripMarkdownForSpeech('**你好**，看[这里](https://x.test) `code`'), '你好，看这里 code');
  const chunker = new SpeechChunker();
  const first = chunker.push('好的，我先看一下。接下来');
  assert.deepEqual(first, ['好的，我先看一下。']);
  assert.deepEqual(chunker.flush(), ['接下来']);
  const speech = [];
  const commands = [];
  const ignored = [];
  const parser = new ScreenReplyParser({
    parseLine: line => parseLine(line, { width: 800, height: 600 }),
    onSpeech: text => speech.push(text),
    onCommand: command => commands.push(command.verb),
    onIgnored: line => ignored.push(line),
  });
  parser.feed('按钮在右上角。\npoint 100 200 "设置"\nclick 10 10\n');
  parser.flush();
  assert.equal(speech.join(''), '按钮在右上角。');
  assert.deepEqual(commands, ['point']);
  assert.equal(ignored.length, 1);
  assert.match(buildScreenContext({ task: '看看', frame: fakeFrame(), elements: null }), /Reply spoken prose/);
});

test('control mode speaks prose and done summaries, and retries a malformed line instead of going silent', async () => {
  const { live, events, actions, runtimeCalls } = capabilityHarness(turn => turn === 1
    ? 'OK change it to read it\nclick 818 58 wait 800\n'
    : 'say "换个方法"\ndone "好了"');
  await live.start();
  await live.setCapabilities({ control: true });
  live.ask('切到 X tab');
  await tick(160);
  assert.equal(runtimeCalls.length, 2, 'malformed command line gets one corrective turn');
  assert.equal(actions.filter(action => action.verb !== 'say').length, 0, 'combined malformed line never runs');
  const spoken = events.filter(event => event.live?.kind === 'say').map(event => event.live.text).join(' ');
  assert.match(spoken, /OK change it to read it/);
  assert.match(spoken, /换个方法/);
  assert.match(spoken, /好了/);
  await live.stop();
});

function nativeHarness({ failConnect = false, background = null } = {}) {
  const events = [];
  const actions = [];
  const provider = {
    features: { inputSampleRate: 24000, outputSampleRate: 24000, tools: true, clientInterrupt: true },
    connected: false, callbacks: null, audioSent: [], texts: [], images: [], toolResults: [], updates: [], interrupts: 0,
    async connect() { if (failConnect) throw new Error('connect denied'); this.connected = true; },
    async disconnect() { this.connected = false; },
    sendAudio(data) { this.audioSent.push(data); return true; },
    sendText(text) { this.texts.push(text); return true; },
    sendImage(image) { this.images.push(image); return true; },
    updateCapabilities(caps, options) { this.updates.push({ caps: { ...caps }, options: { ...options } }); return true; },
    sendToolResult(id, result, options) { this.toolResults.push({ id, result, options }); return true; },
    interrupt() { this.interrupts += 1; return true; },
  };
  const screenState = { starts: 0, closes: 0, captures: 0 };
  const screen = {
    async start() { screenState.starts += 1; },
    async close() { screenState.closes += 1; },
    async capture() { screenState.captures += 1; return fakeFrame(); },
    async frontWindow() { screenState.captures += 1; return null; },
    async accessibility() { return null; },
    async call() { return { structuredContent: { x: 100, y: 120 } }; },
    async act() { return { content: [{ type: 'text', text: 'ok' }] }; },
  };
  const live = new Live({
    screen, engine: {}, background,
    emit: event => events.push(event),
    getModel: () => ({ config: { model: 'gpt-realtime-2.1', provider: 'openai' }, key: 'sk-test' }),
    realtimeFactory: (_config, _key, callbacks) => {
      provider.callbacks = callbacks;
      return provider;
    },
    actuatorFactory: (_scr, onEvent) => ({
      setElementTokens() {}, async cursor() { return { x: 100, y: 120 }; },
      async execute(cmd) { actions.push({ verb: cmd.verb }); onEvent({ type: 'noop' }); return { ok: true, text: '' }; },
    }),
    settleTimeoutMs: 6, settlePollMs: 2, now: () => Date.now(),
  });
  return { live, provider, events, actions, screenState };
}

test('Live auto-selects native realtime, streams audio/transcripts and keeps conversation context', async () => {
  const { live, provider, events } = nativeHarness();
  const status = await live.start();
  assert.equal(status.runtime, 'native');
  assert.equal(status.realtime.id, 'openai');
  assert.equal(status.realtime.inputSampleRate, 24000);
  assert.equal(provider.connected, true);
  assert.equal(live.audioChunk('QUFB'), true);
  assert.deepEqual(provider.audioSent, ['QUFB']);
  provider.callbacks.onAudio({ data: 'QUJD', sampleRate: 24000 });
  assert.equal(events.findLast(event => event.live?.kind === 'audio')?.live.data, 'QUJD');
  provider.callbacks.onTranscript({ role: 'user', delta: '喂', final: false });
  provider.callbacks.onTranscript({ role: 'user', text: '喂，你好', final: true });
  assert.equal(events.findLast(event => event.live?.kind === 'user_text')?.live.text, '喂，你好');
  provider.callbacks.onTranscript({ role: 'assistant', delta: '你好', final: false });
  provider.callbacks.onTranscript({ role: 'assistant', delta: '呀', final: false });
  provider.callbacks.onState('listening');
  assert.equal(events.filter(event => event.live?.kind === 'assistant_text').map(event => event.live.text).join(''), '你好呀');
  assert.deepEqual(live.conversation.slice(-2).map(entry => entry.role), ['user', 'assistant']);
  const asked = live.ask('帮我看一下');
  assert.equal(asked.accepted, true);
  await tick(10);
  assert.deepEqual(provider.texts, ['帮我看一下']);
  provider.callbacks.onSpeechStarted({});
  assert.equal(events.findLast(event => event.live?.kind === 'interrupt')?.live.reason, 'barge-in');
  await live.stop();
  assert.equal(provider.connected, false);
});

test('native realtime updates capabilities/tools and handles tool calls including guarded computer commands', async () => {
  const { live, provider, events, actions, screenState } = nativeHarness();
  await live.start();
  await live.setCapabilities({ screen: true });
  assert.equal(screenState.starts, 1);
  assert.match(provider.updates.at(-1).options.instructions, /sharing their screen/i);
  assert.equal(provider.updates.at(-1).options.tools.some(tool => tool.name === 'computer_command'), false);
  await live.setCapabilities({ control: true });
  assert.equal(provider.updates.at(-1).caps.control, true);
  assert.equal(provider.updates.at(-1).options.tools.some(tool => tool.name === 'computer_command'), true);
  provider.callbacks.onToolCall({ id: 'call-1', name: 'get_current_time', arguments: {} });
  await tick(20);
  assert.equal(provider.toolResults.at(-1).id, 'call-1');
  assert.equal(provider.toolResults.at(-1).result.ok, true);
  provider.callbacks.onToolCall({ id: 'call-2', name: 'computer_command', arguments: { command: 'point 100 120 "这里"' } });
  await tick(40);
  assert.equal(provider.toolResults.at(-1).id, 'call-2');
  assert.equal(provider.toolResults.at(-1).result.ok, true);
  assert.equal(actions.some(action => action.verb === 'point'), true);
  // Screen images are attached when the user starts a new spoken turn.
  provider.callbacks.onSpeechStarted({});
  await tick(30);
  assert.equal(provider.images.length, 1);
  await live.stop();
});

test('native realtime falls back to standard mode when the provider connection fails', async () => {
  const { live, events } = nativeHarness({ failConnect: true });
  const status = await live.start();
  assert.equal(status.runtime, 'standard');
  assert.equal(status.realtime, null);
  assert.equal(events.some(event => event.live?.code === 'LIVE_NATIVE_FALLBACK'), true);
  await live.stop();
});

function backgroundStub() {
  const calls = [];
  const jobs = [];
  return {
    calls, jobs,
    async delegate(task, options = {}) {
      calls.push({ kind: 'delegate', task, options });
      const job = { id: 'bg-test-1', task, status: 'queued' };
      jobs.unshift(job);
      return { ...job };
    },
    list() { return jobs.map(job => ({ ...job })); },
    async append(id, text) { calls.push({ kind: 'append', id, text }); return { ok: true, job: { id } }; },
    async cancel(id) { calls.push({ kind: 'cancel', id }); return { ok: true, job: { id } }; },
  };
}

test('background task commands parse and are detected by the voice parser', () => {
  assert.deepEqual(parseLine('bg_delegate "整理下载文件夹"', {}).command, { verb: 'bg_delegate', text: '整理下载文件夹' });
  assert.deepEqual(parseLine('bg_list', {}).command, { verb: 'bg_list' });
  assert.deepEqual(parseLine('bg_append "bg-1" "只看图片"', {}).command, { verb: 'bg_append', id: 'bg-1', text: '只看图片' });
  assert.deepEqual(parseLine('bg_cancel bg-1', {}).command, { verb: 'bg_cancel', id: 'bg-1' });
  assert.match(parseLine('bg_delegate ""', {}).error, /empty task/);
  const speech = [];
  const commands = [];
  const parser = new ScreenReplyParser({
    parseLine: line => parseLine(line, {}),
    onSpeech: chunk => speech.push(chunk),
    onCommand: command => commands.push(command),
  });
  parser.feed('好，我安排一下。\nbg_delegate "整理下载文件夹"\n');
  parser.flush();
  assert.equal(commands[0].verb, 'bg_delegate');
  assert.equal(commands[0].text, '整理下载文件夹');
  assert.doesNotMatch(speech.join(' '), /bg_delegate/);
});

test('pure voice delegates and reports background tasks without leaving Live', async () => {
  const background = backgroundStub();
  const { live, events, runtimeCalls } = capabilityHarness(() => ['好，这个交给后台。\nbg_delegate "整理下载文件夹"\n'], { screen: false, background });
  await live.start();
  live.ask('这个麻烦你在后台整理一下');
  await tick(140);
  assert.equal(runtimeCalls.length, 1);
  assert.equal(background.calls[0].kind, 'delegate');
  assert.equal(background.calls[0].task, '整理下载文件夹');
  const said = events.filter(event => event.live?.kind === 'say').map(event => event.live.text).join(' ');
  assert.match(said, /放到后台/);
  assert.doesNotMatch(said, /bg_delegate/);
  await live.stop();
});

test('control and native Live modes expose background list/append/cancel and announcements', async () => {
  const background = backgroundStub();
  const { live, events } = capabilityHarness(() => 'bg_list', { background });
  await startControl(live);
  live.ask('后台做得怎么样了');
  await tick(160);
  assert.match(events.filter(event => event.live?.kind === 'say').map(event => event.live.text).join(' '), /后台没有任务/);
  await live.stop();

  const nativeBg = backgroundStub();
  const native = nativeHarness({ background: nativeBg });
  await native.live.start();
  native.provider.callbacks.onToolCall({ id: 't1', name: 'delegate_background_task', arguments: { task: '整理文件' } });
  await tick(15);
  assert.equal(native.provider.toolResults.at(-1).result.ok, true);
  assert.equal(nativeBg.calls.at(-1).kind, 'delegate');
  native.provider.callbacks.onToolCall({ id: 't2', name: 'list_background_tasks', arguments: {} });
  await tick(15);
  assert.equal(native.provider.toolResults.at(-1).result.jobs.length, 1);
  native.provider.callbacks.onToolCall({ id: 't3', name: 'append_background_task', arguments: { task_id: 'bg-test-1', requirement: '只看图片' } });
  await tick(15);
  assert.equal(nativeBg.calls.at(-1).kind, 'append');
  native.provider.callbacks.onToolCall({ id: 't4', name: 'cancel_background_task', arguments: { task_id: 'bg-test-1' } });
  await tick(15);
  assert.equal(nativeBg.calls.at(-1).kind, 'cancel');
  native.live.announceBackground({ status: 'completed', task: '整理文件', summary: '都整理好了' });
  assert.match(native.provider.texts.at(-1), /后台任务通知/);
  await native.live.stop();

  const standard = capabilityHarness(() => [], { background: backgroundStub() });
  await standard.live.start();
  standard.live.announceBackground({ status: 'completed', task: '整理文件', summary: '都整理好了' });
  assert.match(standard.events.filter(event => event.live?.kind === 'say').at(-1).live.text, /后台任务「整理文件」完成了：都整理好了/);
  await standard.live.stop();
});

test('Live actuator retries a window action in the foreground when background input is refused', async () => {
  const calls = [];
  let first = true;
  const screen = {
    async call(name, args) {
      calls.push({ name, args });
      if (first) { first = false; return { isError: true, content: [{ type: 'text', text: 'Background input refused (off_space_or_ax_unresolved)' }] }; }
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  };
  const actuator = new LiveActuator(screen);
  const frame = { scope: 'window', pid: 42, windowId: 7, width: 640, height: 480, fullWidth: 640, fullHeight: 480 };
  const result = await actuator.execute({ verb: 'click', x: 100, y: 50, button: 'left', count: 1 }, frame);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args.delivery_mode, 'foreground');
  assert.equal(calls[1].args.pid, 42);
  assert.equal(calls[1].args.window_id, 7);
});
