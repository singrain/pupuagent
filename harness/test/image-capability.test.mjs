import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PiEngine } from '../pi-engine.mjs';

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
