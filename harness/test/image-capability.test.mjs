import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PiEngine } from '../agent/pi-engine.mjs';

// The model we actually run declares `input: ["text"]` in the SDK's catalogue but reads images
// without complaint. Trusting that metadata made images disappear the moment they travelled with
// a line of text — text went out, picture did not, and nothing said so. The check is gone on
// purpose; this test is here so nobody quietly puts it back.

test('images are offered regardless of what the model catalogue claims', () => {
  const engine = Object.create(PiEngine.prototype);

  // Even a catalogue entry with no image capability must not turn images off: the source of that
  // metadata was wrong for the model in use.
  engine.runtime = {
    getModel() {
      return { id: 'deepseek-flash', input: ['text'] };
    },
  };

  assert.equal(engine.supportsImages({ provider: 'deepseek', model: 'deepseek-flash' }), true);
});

test('a model missing from the catalogue does not turn images off either', () => {
  const engine = Object.create(PiEngine.prototype);
  engine.runtime = {
    getModel() {
      throw new Error('MODEL_NOT_FOUND');
    },
  };

  assert.equal(engine.supportsImages({ provider: 'x', model: 'y' }), true);
});

// `supportsImages` guards one path (a picture riding along with typed text). The read tool guards
// itself a different way: it consults the registered model's `input` list and silently swaps the
// picture for a note when `image` is absent. Fixing only the first left reading a local file blind
// while pasting the same file into the chat worked.
test('a custom endpoint registers its model as image capable', async () => {
  const engine = Object.create(PiEngine.prototype);
  let registered;
  engine.runtime = {
    registerProvider(_provider, config) {
      registered = config;
    },
    async setRuntimeApiKey() {},
    getModel() {
      return { id: 'deepseek-v4.1-flash', input: ['text', 'image'] };
    },
  };

  await engine.model({ baseUrl: 'http://127.0.0.1:8791/v1', model: 'deepseek-v4.1-flash' }, 'k');

  assert.ok(registered, 'the provider must be registered');
  assert.deepEqual(registered.models[0].input, ['text', 'image']);
});
