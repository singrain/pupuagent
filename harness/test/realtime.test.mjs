import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OpenAIRealtimeProvider } from '../live/realtime/openai.mjs';
import { GeminiLiveProvider } from '../live/realtime/gemini.mjs';
import { QwenRealtimeProvider } from '../live/realtime/qwen.mjs';
import { resolveRealtimeProvider, createRealtimeProvider, realtimeProviderInfo } from '../live/realtime/registry.mjs';

class FakeWebSocket {
  static last = null;
  constructor(url, options = {}) {
    this.url = url; this.options = options; this.sent = []; this.readyState = 0; this.closed = false;
    this.handlers = new Map();
    FakeWebSocket.last = this;
    queueMicrotask(() => {
      this.readyState = 1; this.emit('open');
      queueMicrotask(() => this.serverSend({ type: 'session.created' }));
    });
  }
  on(event, fn) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(fn);
  }
  emit(event, ...args) { for (const fn of this.handlers.get(event) || []) fn(...args); }
  send(raw) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    queueMicrotask(() => {
      if (message.setup) this.serverSend({ setupComplete: {} });
      else if (message.type === 'session.update') this.serverSend({ type: 'session.updated', session: message.session });
    });
  }
  serverSend(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
  close() { this.closed = true; this.readyState = 3; this.emit('close'); }
}

function wireProvider(Provider, config = {}, key = 'secret-key') {
  const events = { audio: [], transcripts: [], tools: [], speech: 0, states: [], errors: [], closes: [] };
  const provider = new Provider({
    config, key, instructions: 'Be helpful.',
    capabilities: { screen: false, control: false },
    tools: [{ name: 'get_current_time', description: 'now', parameters: { type: 'object', properties: {} } }],
    WebSocketImpl: FakeWebSocket,
    onAudio: item => events.audio.push(item),
    onTranscript: item => events.transcripts.push(item),
    onToolCall: item => events.tools.push(item),
    onSpeechStarted: item => { events.speech += 1; events.speechArg = item; },
    onState: state => events.states.push(state),
    onError: error => events.errors.push(error.message),
    onClose: item => events.closes.push(item),
  });
  return { provider, events };
}

test('realtime registry detects providers from model/api/config and rejects plain text models', () => {
  assert.equal(resolveRealtimeProvider({ model: 'deepseek-v4.1-flash', baseUrl: 'https://opencode.ai/inference/go/openai/v1' }), null);
  assert.equal(resolveRealtimeProvider({ model: 'gpt-realtime-2.1' }), OpenAIRealtimeProvider);
  assert.equal(resolveRealtimeProvider({ model: 'gemini-live-1' }), GeminiLiveProvider);
  assert.equal(resolveRealtimeProvider({ model: 'qwen3.8-omni-flash-realtime' }), QwenRealtimeProvider);
  assert.equal(resolveRealtimeProvider({ realtimeProvider: 'gemini', model: 'custom' }), GeminiLiveProvider);
  assert.equal(resolveRealtimeProvider({ api: 'openai-realtime' }), OpenAIRealtimeProvider);
  assert.equal(realtimeProviderInfo({ model: 'gpt-realtime-2.1' }).id, 'openai');
  assert.throws(() => createRealtimeProvider({ model: 'custom-text' }, 'k'), /NOT_SUPPORTED/);
  assert.throws(() => createRealtimeProvider({ model: 'gpt-realtime-2.1' }, ''), /KEY_MISSING/);
});

test('OpenAI Realtime adapter configures session, audio, transcripts, tool calls and barge-in', async () => {
  const { provider, events } = wireProvider(OpenAIRealtimeProvider, { model: 'gpt-realtime-2.1', voice: 'marin' });
  await provider.connect();
  const ws = FakeWebSocket.last;
  assert.match(ws.url, /^wss:\/\/api\.openai\.com\/v1\/realtime\?model=gpt-realtime-2\.1$/);
  assert.equal(ws.options.headers.Authorization, 'Bearer secret-key');
  const initial = ws.sent[0];
  assert.equal(initial.type, 'session.update');
  assert.deepEqual(initial.session.output_modalities, ['audio']);
  assert.equal(initial.session.audio.output.voice, 'marin');
  assert.deepEqual(initial.session.audio.input.format, { type: 'audio/pcm', rate: 24000 });
  assert.equal(initial.session.audio.input.turn_detection.type, 'server_vad');
  assert.equal(initial.session.tools[0].name, 'get_current_time');
  assert.equal('input_audio_format' in initial.session, false, 'legacy flat session fields are gone');
  assert.equal(provider.sendAudio('QUFB'), true);
  assert.deepEqual(ws.sent.at(-1), { type: 'input_audio_buffer.append', audio: 'QUFB' });
  provider.sendText('看看这个');
  assert.equal(ws.sent.at(-2).type, 'conversation.item.create');
  assert.equal(ws.sent.at(-1).type, 'response.create');

  ws.serverSend({ type: 'input_audio_buffer.speech_started' });
  assert.equal(events.speech, 1);
  ws.serverSend({ type: 'response.output_audio.delta', delta: 'QUJD' });
  assert.deepEqual(events.audio.at(-1), { data: 'QUJD', sampleRate: 24000 });
  ws.serverSend({ type: 'response.audio.delta', delta: 'REg=' });
  assert.deepEqual(events.audio.at(-1), { data: 'REg=', sampleRate: 24000 }, 'beta event name still works for older endpoints');
  ws.serverSend({ type: 'response.audio_transcript.delta', delta: '你好' });
  ws.serverSend({ type: 'response.audio_transcript.done', transcript: '你好。' });
  ws.serverSend({ type: 'conversation.item.input_audio_transcription.completed', transcript: '喂' });
  assert.equal(events.transcripts[0].role, 'assistant');
  assert.equal(events.transcripts[0].delta, '你好');
  assert.equal(events.transcripts.at(-1).role, 'user');
  assert.equal(events.transcripts.at(-1).text, '喂');
  ws.serverSend({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call-1', name: 'get_current_time', arguments: '{"tz":"Asia/Shanghai"}' } });
  assert.deepEqual(events.tools.at(-1), { id: 'call-1', name: 'get_current_time', arguments: { tz: 'Asia/Shanghai' } });
  provider.sendToolResult('call-1', { now: '2026-12-17T12:00:00Z' });
  assert.equal(ws.sent.at(-2).item.type, 'function_call_output');
  assert.equal(ws.sent.at(-1).type, 'response.create');
  provider.updateCapabilities({ screen: true, control: false }, { instructions: 'Screen mode.' });
  const update = ws.sent.at(-1);
  assert.equal(update.type, 'session.update');
  assert.equal(update.session.instructions, 'Screen mode.');
  assert.equal(update.session.model, undefined, 'voice/model stay immutable after start');
  assert.equal(update.session.audio, undefined);
  ws.serverSend({ type: 'response.done' });
  assert.equal(events.states.at(-1), 'listening');
  provider.interrupt();
  assert.equal(ws.sent.at(-2).type, 'response.cancel');
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.clear');
  await provider.disconnect();
  assert.equal(ws.closed, true);
});

test('Gemini Live adapter sends setup/audio/images and maps audio, interruption and tools', async () => {
  const { provider, events } = wireProvider(GeminiLiveProvider, { model: 'gemini-live-1', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' });
  await provider.connect();
  const ws = FakeWebSocket.last;
  assert.equal(ws.url, 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=secret-key');
  const setup = ws.sent[0].setup;
  assert.equal(setup.model, 'models/gemini-live-1');
  assert.equal(setup.generationConfig.responseModalities[0], 'AUDIO');
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.deepEqual(setup.outputAudioTranscription, {});
  assert.equal(setup.tools[0].functionDeclarations[0].name, 'get_current_time');
  assert.equal(provider.sendAudio('QUFB'), true);
  assert.deepEqual(ws.sent.at(-1), { realtimeInput: { audio: { data: 'QUFB', mimeType: 'audio/pcm;rate=16000' } } });
  assert.equal(provider.sendImage({ data: 'QUJD', mimeType: 'image/jpeg' }), true);
  assert.equal(ws.sent.at(-1).realtimeInput.video.mimeType, 'image/jpeg');
  provider.sendText('问题');
  assert.equal(ws.sent.at(-1).clientContent.turnComplete, true);
  ws.serverSend({ toolCall: { functionCalls: [{ id: 'g1', name: 'get_current_time', args: {} }] } });
  assert.equal(events.tools.at(-1).id, 'g1');
  provider.sendToolResult('g1', { now: 'now' }, { name: 'get_current_time' });
  assert.equal(ws.sent.at(-1).toolResponse.functionResponses[0].name, 'get_current_time');
  ws.serverSend({ serverContent: { modelTurn: { parts: [
    { inlineData: { data: 'QUJD', mimeType: 'audio/pcm;rate=24000' } },
    { text: '你好' },
  ] } } });
  assert.deepEqual(events.audio.at(-1), { data: 'QUJD', sampleRate: 24000 });
  assert.equal(events.transcripts.at(-1).role, 'assistant');
  ws.serverSend({ serverContent: { interrupted: true } });
  assert.equal(events.speech, 1);
  assert.equal(events.speechArg.interrupted, true);
  ws.serverSend({ serverContent: { turnComplete: true } });
  assert.equal(events.states.at(-1), 'listening');
  assert.equal(provider.interrupt(), false);
});

test('Qwen Realtime adapter uses its endpoint, workspace header and voice defaults', async () => {
  const { provider, events } = wireProvider(QwenRealtimeProvider, { model: 'qwen3.8-omni-flash-realtime', workspaceId: 'ws-1', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' });
  await provider.connect();
  const ws = FakeWebSocket.last;
  assert.match(ws.url, /^wss:\/\/dashscope\.aliyuncs\.com\/api-ws\/v1\/realtime\?model=qwen3\.8-omni-flash-realtime$/);
  assert.equal(ws.options.headers.Authorization, 'Bearer secret-key');
  assert.equal(ws.options.headers['X-DashScope-WorkSpace'], 'ws-1');
  const session = ws.sent[0].session;
  assert.deepEqual(session.modalities, ['text', 'audio']);
  assert.equal(session.voice, 'Tina');
  assert.equal(session.audio.output.voice, 'Tina');
  assert.equal(session.audio.input.format.sample_rate, 16000);
  assert.equal(session.turn_detection.type, 'server_vad');
  ws.serverSend({ type: 'response.audio.delta', delta: 'QUFB' });
  assert.deepEqual(events.audio.at(-1), { data: 'QUFB', sampleRate: 24000 });
  ws.serverSend({ type: 'response.audio_transcript.delta', delta: '好的' });
  assert.equal(events.transcripts.at(-1).delta, '好的');
});
