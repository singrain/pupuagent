// 项目图标的白名单。前端有一份负责怎么画，后端这份负责拦脏数据；id 是唯一的约定，
// 不在这里的一律当没选过，回落默认——写进索引的东西必须能被这一版画出来。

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

/// 认不出的 id 一律返回空字符串，由调用方决定是「保留原值」还是「回落默认」。
export function cleanProjectIcon(value) {
  const id = String(value ?? '').trim();
  return PROJECT_ICONS.includes(id) ? id : '';
}
