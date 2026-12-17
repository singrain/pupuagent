/// Live capability state and command classification.
///
/// Voice is the default Live mode: no screen capture and no computer control.
/// Screen sharing enables observation and overlay drawing only; computer
/// control requires screen sharing and is the only mode that may click/type.

export const DEFAULT_CAPABILITIES = Object.freeze({ screen: false, control: false });

/// Normalize a requested capability change.
///
/// Turning screen off always turns control off. Turning control on always turns
/// screen on. Omitted fields keep their current value.
export function normalizeCapabilities(input = {}, current = DEFAULT_CAPABILITIES) {
  let screen = input.screen === true ? true : input.screen === false ? false : current?.screen === true;
  let control = input.control === true ? true : input.control === false ? false : current?.control === true;
  // Turning screen off wins over a stale control flag. Turning control on turns
  // screen on, because control cannot work without seeing the screen.
  if (input.screen === false) control = false;
  else if (control) screen = true;
  if (!screen) control = false;
  return { screen, control };
}

export function capabilityMode(capabilities = DEFAULT_CAPABILITIES) {
  if (capabilities.control) return 'control';
  if (capabilities.screen) return 'screen';
  return 'voice';
}

/// Drawing commands allowed with screen sharing even when computer control is off.
export const OVERLAY_VERBS = new Set(['point', 'box', 'circle', 'arrow', 'highlight', 'clear']);

/// Commands that change the computer, allowed only with explicit control.
export const CONTROL_VERBS = new Set([
  'click', 'double', 'move', 'drag', 'scroll', 'type', 'press', 'hold', 'release',
  'wait', 'open', 'el_press', 'el_type',
]);

export function isOverlayVerb(verb) { return OVERLAY_VERBS.has(verb); }
export function isControlVerb(verb) { return CONTROL_VERBS.has(verb); }

/// Commands that talk to the background Agent rather than the computer.
/// They are allowed in every Live mode, including pure voice.
export const BACKGROUND_VERBS = new Set(['bg_delegate', 'bg_list', 'bg_append', 'bg_cancel']);
export function isBackgroundVerb(verb) { return BACKGROUND_VERBS.has(verb); }
