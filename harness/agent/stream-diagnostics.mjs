// Observe protocol shape and timing only. Never retain bodies, headers or arguments.
export function observeModelStream(streamFunction, record, now = () => performance.now()) {
  return function (model, context, options = {}) {
    const started = now();
    const count = { api: model.api, messages: context.messages?.length || 0,
      wireEvents: 0, wireTextChars: 0, wireReasoningChars: 0, wireToolChunks: 0,
      firstEventMs: null, responseMs: null };
    const length = value => typeof value === 'string' ? value.length : 0;
    const observe = event => {
      count.wireEvents++;
      count.firstEventMs ??= Math.round(now() - started);
      for (const choice of event.choices || []) {
        const delta = choice.delta || {};
        count.wireTextChars += length(delta.content);
        count.wireReasoningChars += length(delta.reasoning_content || delta.reasoning || delta.reasoning_text);
        count.wireToolChunks += delta.tool_calls?.length || 0;
      }
      if (event.type === 'content_block_delta') {
        count.wireTextChars += length(event.delta?.text);
        count.wireReasoningChars += length(event.delta?.thinking);
        if (event.delta?.type === 'input_json_delta') count.wireToolChunks++;
      }
    };
    const wrapped = { ...options,
      onResponse: async (response, target) => {
        count.responseMs ??= Math.round(now() - started);
        count.httpStatus = response.status;
        return options.onResponse?.(response, target);
      },
      onProviderStreamEvent: async (event, target) => {
        observe(event);
        return options.onProviderStreamEvent?.(event, target);
      },
    };
    const track = stream => {
      // result() observes the shared result promise; it does not consume the stream.
      void stream.result().then(message => {
        try {
          record({ ...count, elapsedMs: Math.round(now() - started),
            stopReason: message.stopReason,
            decodedTextChars: (message.content || []).reduce((n, b) => n + (b.type === 'text' ? length(b.text) : 0), 0),
            decodedToolCalls: (message.content || []).filter(b => b.type === 'toolCall').length });
        } catch { /* Diagnostics must never fail the run or trigger replay. */ }
      }, () => {});
      return stream;
    };
    const stream = streamFunction.call(this, model, context, wrapped);
    return typeof stream?.then === 'function' ? stream.then(track) : track(stream);
  };
}
