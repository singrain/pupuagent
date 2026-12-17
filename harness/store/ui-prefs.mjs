import { join } from 'node:path';
import { readJson, writeJson } from '../store.mjs';

/// UI preferences: display only, never model behaviour.
///
/// A separate file, not the model config: config is which model to talk to, these are
/// display choices — mixing them hides which change alters behaviour.
///
/// Defaults live in DEFAULTS only; two copies would drift.
const DEFAULTS = {
  /// Show model reasoning. Off by default: it would add a wall of text to every reply.
  showReasoning: false,

  /// Appearance: system / light / dark.
  ///
  /// Default follows the system — an unexpressed preference is already macOS's.
  themeMode: 'system',

  /// System notifications on new messages. On by default: the dock dot is easy to miss.
  notifications: true,

  /// UI language: system, or a specific language.
  ///
  /// Defaults follow the system. Defaults and whitelist are separate: what to use when
  /// unchosen vs what counts as valid.
  locale: 'system',

  /// Helper model: empty follows the main chat, else a connected model's id.
  ///
  /// Store the id, not the name: a typo'd name fails silently and falls back to the main
  /// model. An id must match something really connected.
  helperProfileId: '',

  /// Dedicated Live model: either a connected profile id, or a dedicated
  /// realtime config (JSON string, non-secret) plus its keychain account.
  liveProfileId: '',
  liveModelConfig: '',
  liveModelAccount: '',
};

/// Valid values for enum preferences; anything else is refused — a typo would fall back
/// to default and silently reset later.
const ENUMS = {
  themeMode: ['system', 'light', 'dark'],
  locale: ['system', 'zh-Hans', 'zh-Hant', 'en', 'es', 'pt', 'ja', 'ko'],
};

/// Whether this value may be stored.
///
/// Booleans, enums and free text are checked separately: one typeof check silently
/// dropped strings — the helper model's default empty string was neither bool nor enum,
/// so it never saved and always reverted after restart.
const acceptable = (key, value) => {
  const fallback = DEFAULTS[key];
  if (typeof fallback === 'boolean') return typeof value === 'boolean';
  if (ENUMS[key]) return ENUMS[key].includes(value);
  if (key === 'liveModelConfig') return typeof value === 'string' && value.length <= 2000;
  // The rest is free text (like the helper model): accept strings, cap length.
  return typeof fallback === 'string' && typeof value === 'string' && value.length <= 200;
};

export class UiPrefs {
  constructor(root) {
    this.path = join(root, 'ui-prefs.json');
    this.values = { ...DEFAULTS };
  }

  async init() {
    const saved = await readJson(this.path, {});
    const clean = saved && typeof saved === 'object' ? saved : {};
    // Merge per key rather than replace: a new preference still gets its default on old files.
    this.values = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (acceptable(key, clean[key])) this.values[key] = clean[key];
    }
    return this;
  }

  get() {
    return { ...this.values };
  }

  /// Accept only keys in DEFAULTS, and only booleans.
  ///
  /// Unknown keys are ignored, not stored: a front-end rename would leave junk nobody reads.
  async set(patch) {
    if (!patch || typeof patch !== 'object') return this.get();
    for (const key of Object.keys(DEFAULTS)) {
      if (acceptable(key, patch[key])) this.values[key] = patch[key];
    }
    await writeJson(this.path, this.values);
    return this.get();
  }
}
