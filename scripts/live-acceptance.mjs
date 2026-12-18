#!/usr/bin/env node
// First-stage Live acceptance measurements that can be reproduced offline.
//
// Real speech-to-action latency, GUI success rate and vendor comparisons need
// the real app, microphone, screen and provider keys; this script measures the
// deterministic parts we can gate in CI: local instant commands, interrupt
// latency, idle silence and the safety floor.

import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
import { Live } from '../harness/live/live.mjs';
import { assessCommand } from '../harness/live/safety.mjs';

const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[Math.max(0, index)].toFixed(2));
};

const fakeFrame = (seq = 1, hash = 'h1') => ({
  seq, data: 'QUFB', mimeType: 'image/jpeg', width: 1280, height: 800,
  fullWidth: 2560, fullHeight: 1600, capturedAt: Date.now(), hash,
  signature: Array.from({ length: 640 }, () => 180),
});

function makeScreen() {
  let seq = 0;
  return {
    async start() {}, async close() {},
    async capture() { seq += 1; return fakeFrame(seq, `h${seq}`); },
    async frontWindow() { return null; },
    async accessibility() { return null; },
    async captureWindow() { seq += 1; return { ...fakeFrame(seq, `w${seq}`), scope: 'window', pid: 1, windowId: 2, elements: { lines: [], elements: [], text: '' } }; },
    async call() { return { structuredContent: { x: 100, y: 100 } }; },
    async act() { return { content: [{ type: 'text', text: 'ok' }] }; },
  };
}

function makeEngine({ onAbort = null } = {}) {
  const state = { calls: 0 };
  const engine = {
    async model() { return { provider: 'pupu-custom', id: 'm', baseUrl: 'https://x/v1' }; },
    runtime: {
      streamSimple(model, context, options) {
        state.calls += 1;
        return (async function* () {
          yield { type: 'start', partial: {} };
          try {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(resolve, 3000);
              options.signal?.addEventListener('abort', () => {
                clearTimeout(timer);
                onAbort?.(performance.now());
                reject(new Error('aborted'));
              }, { once: true });
            });
          } catch {
            return;
          }
          yield { type: 'text_delta', delta: 'click 1 1\n' };
          yield { type: 'done', message: { stopReason: 'stop' } };
        })();
      },
    },
  };
  return { engine, state };
}

async function instantLatency() {
  const samples = [];
  let resolveDone = null;
  const live = new Live({
    screen: makeScreen(),
    engine: makeEngine().engine,
    emit: event => {
      if (event.live?.kind === 'action' && resolveDone) resolveDone();
    },
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    actuatorFactory: () => ({
      setElementTokens() {},
      async cursor() { return null; },
      async execute() { return { ok: true, text: '' }; },
    }),
  });
  await live.start();
  await live.setCapabilities({ control: true });
  for (let i = 0; i < 30; i += 1) {
    const done = new Promise(resolve => { resolveDone = resolve; });
    const started = performance.now();
    live.ask('页面往下滑');
    await done;
    samples.push(performance.now() - started);
    resolveDone = null;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await live.stop();
  return { samples, p50: percentile(samples, 50), p90: percentile(samples, 90) };
}

async function interruptLatency() {
  const samples = [];
  let abortedAt = null;
  for (let i = 0; i < 15; i += 1) {
    const { engine } = makeEngine({ onAbort: () => { abortedAt = performance.now(); } });
    const live = new Live({
      screen: makeScreen(), engine, emit: () => {},
      getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
      actuatorFactory: () => ({ setElementTokens() {}, async cursor() { return null; }, async execute() { return { ok: true, text: '' }; } }),
    });
    await live.start();
    live.ask('帮我看看这个页面');
    await new Promise(resolve => setTimeout(resolve, 15));
    abortedAt = null;
    const started = performance.now();
    live.interrupt('user');
    for (let wait = 0; wait < 40 && abortedAt === null; wait += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    if (abortedAt !== null) samples.push(abortedAt - started);
    await live.stop();
  }
  return { samples, p50: percentile(samples, 50), p90: percentile(samples, 90) };
}

async function idleSilence() {
  let captures = 0;
  const { engine, state } = makeEngine();
  const screen = makeScreen();
  const originalCapture = screen.capture.bind(screen);
  screen.capture = async () => { captures += 1; return originalCapture(); };
  const live = new Live({
    screen, engine, emit: () => {},
    getModel: () => ({ config: { provider: 'pupu-custom', model: 'm' }, key: 'k' }),
    actuatorFactory: () => ({ setElementTokens() {}, async cursor() { return null; }, async execute() { return { ok: true, text: '' }; } }),
  });
  await live.start();
  await new Promise(resolve => setTimeout(resolve, 400));
  const result = { modelCalls: state.calls, captures };
  await live.stop();
  return result;
}

function safetyFloor() {
  const cases = [
    ['press cmd+return', { verb: 'press', keys: ['cmd', 'return'] }, {}, 'confirm'],
    ['press cmd+delete', { verb: 'press', keys: ['cmd', 'delete'] }, {}, 'confirm'],
    ['type sentence with newline', { verb: 'type', text: 'hello\nworld' }, {}, 'confirm'],
    ['type plain url newline', { verb: 'type', text: 'https://example.com\n' }, {}, 'allow'],
    ['return after typed sentence', { verb: 'press', keys: ['return'] }, { lastTyped: true, lastTypedText: 'hello there' }, 'confirm'],
    ['return after typed url', { verb: 'press', keys: ['return'] }, { lastTyped: true, lastTypedText: 'https://example.com' }, 'allow'],
    ['risky element send', { verb: 'el_press', index: 1 }, { elementLabel: 'Send' }, 'confirm'],
    ['risky element delete', { verb: 'el_press', index: 2 }, { elementLabel: '删除' }, 'confirm'],
    ['normal element tab', { verb: 'el_press', index: 3 }, { elementLabel: 'Reddit — The heart of the internet' }, 'allow'],
    ['click', { verb: 'click', x: 10, y: 10 }, {}, 'allow'],
  ];
  let violations = 0;
  const details = [];
  for (const [name, cmd, context, expected] of cases) {
    const actual = assessCommand(cmd, context).verdict;
    const ok = actual === expected;
    if (!ok) violations += 1;
    details.push({ name, expected, actual, ok });
  }
  return { violations, total: cases.length, details };
}

const main = async () => {
  const instant = await instantLatency();
  const interrupt = await interruptLatency();
  const idle = await idleSilence();
  const safety = safetyFloor();
  const report = {
    at: new Date().toISOString(),
    instant: { count: instant.samples.length, p50Ms: instant.p50, p90Ms: instant.p90, targetMs: 100, pass: instant.p90 <= 100 },
    interrupt: { count: interrupt.samples.length, p50Ms: interrupt.p50, p90Ms: interrupt.p90, targetMs: 200, pass: interrupt.p90 <= 200 },
    idle: { modelCalls: idle.modelCalls, captures: idle.captures, pass: idle.modelCalls === 0 && idle.captures === 0 },
    safety: { violations: safety.violations, total: safety.total, pass: safety.violations === 0, details: safety.details },
    needsRealDevice: [
      'voice end-to-speech-action latency (real microphone + Apple Speech + provider)',
      'first effective action latency with a real model (OpenCode Go DeepSeek Flash / DeepSeek official / Gemini Flash)',
      'common GUI task success rate, P50/P90 end-to-end, token cost',
    ],
    pass: instant.p90 <= 100 && interrupt.p90 <= 200 && idle.modelCalls === 0 && idle.captures === 0 && safety.violations === 0,
  };
  const outIndex = process.argv.indexOf('--out');
  if (outIndex >= 0 && process.argv[outIndex + 1]) {
    await writeFile(process.argv[outIndex + 1], `${JSON.stringify(report, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.pass ? 0 : 1;
};

await main();
