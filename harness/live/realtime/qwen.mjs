import { OpenAIRealtimeProvider } from './openai.mjs';

/// Qwen-Omni Realtime adapter. It follows the OpenAI Realtime event surface
/// (audio buffer, response audio deltas, server VAD, function calls) with a
/// DashScope/QwenCloud endpoint and session fields.
export class QwenRealtimeProvider extends OpenAIRealtimeProvider {
  static id = 'qwen';
  static label = 'Qwen Realtime';
  static capabilities = {
    audioInput: true, audioOutput: true, textInput: true, imageInput: true,
    tools: true, serverVad: true, clientInterrupt: true,
    inputSampleRate: 16000, outputSampleRate: 24000,
  };

  _model() { return String(this.config.model || 'qwen3.8-omni-flash-realtime'); }
  _url() {
    let raw = String(this.config.baseUrl || 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime')
      .replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    if (!/\/api-ws\//i.test(raw)) {
      // Profile baseUrl may be the OpenAI-compatible chat endpoint; the realtime
      // path lives on the same host under /api-ws/v1/realtime.
      try {
        const parsed = new URL(raw.replace(/^ws/i, 'http'));
        raw = `wss://${parsed.host}/api-ws/v1/realtime`;
      } catch { raw = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime'; }
    }
    raw = raw.replace(/\/+$/, '');
    return `${raw}${raw.includes('?') ? '&' : '?'}model=${encodeURIComponent(this._model())}`;
  }
  _headers() {
    const headers = { Authorization: `Bearer ${this.key}` };
    if (this.config.workspaceId) headers['X-DashScope-WorkSpace'] = String(this.config.workspaceId);
    return headers;
  }
  _sessionPayload(initial = false) {
    const caps = this.features || {};
    if (!initial) {
      return { type: 'session.update', session: { modalities: ['text', 'audio'], instructions: this.instructions, tools: this._toolsPayload() } };
    }
    const inputRate = caps.inputSampleRate || 16000;
    const outputRate = caps.outputSampleRate || 24000;
    const voice = this.config.voice || 'Tina';
    return {
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'],
        voice,
        instructions: this.instructions,
        turn_detection: caps.serverVad === false ? null : { type: this.config.vadType || 'server_vad' },
        audio: {
          input: { format: { type: 'pcm', sample_rate: inputRate, sample_format: 's16le', channels: 1, packing: 'interleaved', channel_layout: 'mono' } },
          output: { voice, format: { type: 'pcm', sample_rate: outputRate } },
        },
        tools: this._toolsPayload(),
      },
    };
  }
}
