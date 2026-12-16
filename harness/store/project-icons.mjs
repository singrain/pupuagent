// Project icon whitelist: the front end draws, the back end rejects dirty data; ids are the contract.
// Unknown ids count as never chosen and fall back to default.

export const PROJECT_ICONS = [
  'code',
  'gamepad',
  'doc',
  'chart',
  'brush',
  'cube',
  'terminal',
  'globe',
  'monitor',
  'spark',
  'chat',
  'folder',
];

export const DEFAULT_PROJECT_ICON = 'folder';

/// Unknown id returns empty string; callers decide keep or fall back.
export function cleanProjectIcon(value) {
  const id = String(value ?? '').trim();
  return PROJECT_ICONS.includes(id) ? id : '';
}
