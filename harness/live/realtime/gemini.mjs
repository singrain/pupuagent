import { RealtimeProvider, normalizeToolCall } from './provider.mjs';

/// Google Gemini Live (BidiGenerateContent) WebSocket adapter.
///
/// Audio input is PCM16 base64 (16 kHz); output audio parts carry their own
/// mime rate (`audio/pcm;rate=24000`). Server-side VAD handles turn taking and
/// `interrupted` marks barge-in.
export class GeminiLiveProvider extends RealtimeProvider {
  static id = 'gemini';
  static label = 'Gemini Live';
  static capabilities = {
    audioInput: true, audioOutput: true, textInput: true, imageInput: true,
    tools: true, serverVad: true, clientInterrupt: false,
    inputSampleRate: 16000, outputSampleRate: 24000,
  };

  _model() { return String(this.config.model || 'gemini-live-1').replace(/^models\//, ''); }
  _url() {
    let base = String(this.config.baseUrl || 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent')
      .replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    if (!/BidiGenerateContent/i.test(base)) {
      try {
        const parsed = new URL(base.replace(/^ws/i, 'http'));
        base = `wss://${parsed.host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`;
      } catch { base = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'; }
    }
    return `${base}${base.includes('?') ? '&' : '?'}key=${encodeURIComponent(this.key)}`;
  }
  _setupPayload() {
    const declarations = (this.tools || []).map(tool => ({
      name: tool.name, description: tool.description || '',
      parameters: tool.parameters || { type: 'object', properties: {} },
    }));
    return {
      setup: {
        model: `models/${this._model()}`,
        generationConfig: { responseModalities: ['AUDIO'] },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        systemInstruction: { parts: [{ text: this.instructions }] },
        ...(declarations.length ? { tools: [{ functionDeclarations: declarations }] } : {}),
      },
    };
  }
  async _connect() {
    await this._openSocket(this._url(), {});
    const ready = this._waitFor(event => Boolean(event?.setupComplete), 'REALTIME_SETUP_TIMEOUT');
    this._sendJson(this._setupPayload());
    await ready;
  }
  sendAudio(data) {
    const rate = this.features.inputSampleRate || 16000;
    return this._sendJson({ realtimeInput: { audio: { data: String(data || ''), mimeType: `audio/pcm;rate=${rate}` } } });
  }
  sendText(text) {
    const value = String(text || '').trim();
    if (!value) return false;
    return this._sendJson({ clientContent: { turns: [{ role: 'user', parts: [{ text: value }] }], turnComplete: true } });
  }
  sendImage({ data, mimeType } = {}) {
    if (!data) return false;
    return this._sendJson({ realtimeInput: { video: { data, mimeType: mimeType || 'image/jpeg' } } });
  }
  sendToolResult(callId, result, { name = '' } = {}) {
    const response = typeof result === 'string' ? { result } : (result && typeof result === 'object' ? result : { result });
    return this._sendJson({
      toolResponse: { functionResponses: [{ id: String(callId || ''), name: String(name || ''), response }] },
    });
  }
  updateCapabilities(capabilities, { instructions, tools } = {}) {
    // BidiGenerateContent setup is fixed for a connection; keep the latest
    // state for diagnostics/tests, and reconnect when the caller wants new tools.
    super.updateCapabilities(capabilities, { instructions, tools });
    return false;
  }
  cancelResponse() { return false; }
  interrupt() {
    // Gemini uses server VAD; local playback is cleared by Live immediately.
    this._emitState('listening');
    return false;
  }
  _handleEvent(event) {
    if (!event || typeof event !== 'object') return;
    if (event.setupComplete) { this._emitState('listening'); return; }
    if (event.goAway) { this._emitError(new Error('GEMINI_GO_AWAY')); return; }
    if (event.toolCall?.functionCalls) {
      for (const call of event.toolCall.functionCalls) {
        this.callbacks.onToolCall(normalizeToolCall({ id: call.id, name: call.name, arguments: call.args }));
      }
    }
    const content = event.serverContent;
    if (!content) return;
    if (content.interrupted) {
      this._emitState('listening');
      this.callbacks.onSpeechStarted({ interrupted: true });
      return;
    }
    if (content.inputTranscription?.text) {
      this._emitTranscript({ role: 'user', delta: content.inputTranscription.text, text: content.inputTranscription.text, final: Boolean(content.inputTranscription.finished) });
    }
    if (content.outputTranscription?.text) {
      this._emitTranscript({ role: 'assistant', delta: content.outputTranscription.text, text: content.outputTranscription.text, final: Boolean(content.outputTranscription.finished) });
    }
    for (const part of content.modelTurn?.parts || []) {
      if (part.inlineData?.data) {
        const mime = String(part.inlineData.mimeType || '');
        const rateMatch = /rate=(\d+)/i.exec(mime);
        this._emitAudio(part.inlineData.data, rateMatch ? Number(rateMatch[1]) : (this.features.outputSampleRate || 24000));
        this._emitState('speaking');
      }
      if (part.text) {
        this._emitTranscript({ role: 'assistant', delta: part.text, text: part.text, final: false });
      }
    }
    if (content.turnComplete) this._emitState('listening');
  }
}
