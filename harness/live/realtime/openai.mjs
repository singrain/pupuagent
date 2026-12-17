import { RealtimeProvider, normalizeToolCall } from './provider.mjs';

/// OpenAI Realtime API WebSocket adapter.
///
/// Audio is PCM16 base64 (24 kHz mono by default), server VAD handles turn
/// taking, and function calls are surfaced through onToolCall.
export class OpenAIRealtimeProvider extends RealtimeProvider {
  static id = 'openai';
  static label = 'OpenAI Realtime';
  static capabilities = {
    audioInput: true, audioOutput: true, textInput: true, imageInput: true,
    tools: true, serverVad: true, clientInterrupt: true,
    inputSampleRate: 24000, outputSampleRate: 24000,
  };

  _model() { return String(this.config.model || 'gpt-realtime-2.1'); }
  _url() {
    const raw = String(this.config.baseUrl || 'wss://api.openai.com/v1/realtime').replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:').replace(/\/+$/, '');
    const base = /\/realtime$/i.test(raw) ? raw : `${raw}/realtime`;
    return `${base}?model=${encodeURIComponent(this._model())}`;
  }
  _headers() {
    return { Authorization: `Bearer ${this.key}` };
  }
  _toolsPayload() {
    return (this.tools || []).map(tool => ({
      type: 'function', name: tool.name, description: tool.description || '',
      parameters: tool.parameters || { type: 'object', properties: {} },
    }));
  }
  _sessionPayload(initial = false) {
    const caps = this.features || {};
    if (!initial) {
      // Voice and model are fixed once the session has produced audio; only
      // instructions/tools are safe to update on capability changes.
      return { type: 'session.update', session: { type: 'realtime', instructions: this.instructions, tools: this._toolsPayload() } };
    }
    const rate = caps.inputSampleRate || 24000;
    const outputRate = caps.outputSampleRate || 24000;
    const vad = caps.serverVad === false ? null : { type: this.config.vadType || 'server_vad' };
    return {
      type: 'session.update',
      session: {
        type: 'realtime',
        model: this._model(),
        output_modalities: ['audio'],
        instructions: this.instructions,
        audio: {
          input: {
            format: { type: 'audio/pcm', rate },
            ...(this.config.transcription === false ? {} : { transcription: { model: this.config.transcriptionModel || 'gpt-4o-mini-transcribe' } }),
            turn_detection: vad,
          },
          output: {
            format: { type: 'audio/pcm', rate: outputRate },
            voice: this.config.voice || 'marin',
          },
        },
        tools: this._toolsPayload(),
      },
    };
  }
  _sendSessionUpdate(initial = false) { return this._sendJson(this._sessionPayload(initial)); }
  async _connect() {
    await this._openSocket(this._url(), this._headers());
    await this._waitFor(event => event?.type === 'session.created', 'REALTIME_SESSION_CREATED_TIMEOUT');
    const updated = this._waitFor(event => event?.type === 'session.updated', 'REALTIME_SESSION_UPDATE_TIMEOUT');
    this._sendSessionUpdate(true);
    await updated;
  }
  updateCapabilities(capabilities, options = {}) {
    super.updateCapabilities(capabilities, options);
    return this._sendSessionUpdate(false);
  }
  sendAudio(data) { return this._sendJson({ type: 'input_audio_buffer.append', audio: String(data || '') }); }
  sendText(text) {
    const value = String(text || '').trim();
    if (!value) return false;
    this._sendJson({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: value }] } });
    return this._sendJson({ type: 'response.create' });
  }
  sendImage({ data, mimeType } = {}) {
    if (!data) return false;
    return this._sendJson({
      type: 'conversation.item.create',
      item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:${mimeType || 'image/jpeg'};base64,${data}` }] },
    });
  }
  sendToolResult(callId, result) {
    const output = typeof result === 'string' ? result : JSON.stringify(result ?? {});
    const ok = this._sendJson({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: String(callId || ''), output },
    });
    this._sendJson({ type: 'response.create' });
    return ok;
  }
  cancelResponse() { return this._sendJson({ type: 'response.cancel' }); }
  interrupt() {
    this._sendJson({ type: 'response.cancel' });
    this._sendJson({ type: 'input_audio_buffer.clear' });
    this._emitState('listening');
    return true;
  }
  _handleEvent(event) {
    if (!event || typeof event !== 'object') return;
    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        this.callbacks.onSpeechStarted({});
        break;
      case 'response.created':
        this._emitState('thinking');
        break;
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        this._emitAudio(event.delta, this.features.outputSampleRate || 24000);
        this._emitState('speaking');
        break;
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
      case 'response.output_text.delta':
        this._emitTranscript({ role: 'assistant', delta: event.delta || event.text || '', final: false });
        break;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
      case 'response.output_text.done':
        this._emitTranscript({ role: 'assistant', text: event.transcript || event.text || '', final: true });
        break;
      case 'conversation.item.input_audio_transcription.delta':
        this._emitTranscript({ role: 'user', delta: event.delta || '', final: false });
        break;
      case 'conversation.item.input_audio_transcription.completed':
        this._emitTranscript({ role: 'user', text: event.transcript || '', final: true });
        break;
      case 'response.output_item.done': {
        const item = event.item;
        if (item?.type === 'function_call') {
          this.callbacks.onToolCall(normalizeToolCall({ id: item.call_id || item.id, name: item.name, arguments: item.arguments }));
        }
        break;
      }
      case 'response.done':
        this._emitState('listening');
        break;
      default:
        break;
    }
  }
}
