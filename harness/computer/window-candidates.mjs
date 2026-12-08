// Candidate policy for interactive, explicitly selected app windows. The full
// computer-tool catalog retains its own broader discovery behavior.
export function windowCandidates(payload, pid, { visibility = 'visible' } = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !['visible', 'all'].includes(visibility)) throw new Error('DESKTOP_ARGUMENT_DENIED');
  const windows = Array.isArray(payload) ? payload : payload?.windows;
  if (!Array.isArray(windows)) return [];
  const seen = new Set(), result = [];
  for (const window of windows) {
    if (!window || window.pid !== pid || !Number.isSafeInteger(window.window_id) || window.window_id < 0 || window.window_id > 0xffffffff) continue;
    // Unknown dimensions remain unknown; only explicitly invalid dimensions are excluded.
    const geometry = [window, window.bounds, window.frame, window.size].filter(value => value && typeof value === 'object');
    if (geometry.some(value => ['width', 'height'].some(key => Object.hasOwn(value, key) &&
      (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || value[key] <= 0)))) continue;
    if (typeof window.layer === 'number' && window.layer !== 0) continue;
    if (visibility === 'visible' && (window.is_on_screen === false || window.on_current_space === false)) continue;
    if (seen.has(window.window_id)) continue;
    seen.add(window.window_id);
    result.push({ window_id: window.window_id, pid,
      title: typeof window.title === 'string' ? window.title.trim().slice(0, 240) : '' });
  }
  return result;
}
