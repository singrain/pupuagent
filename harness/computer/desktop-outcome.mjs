import { createHash } from 'node:crypto';
// Adapter for the pinned Cua Driver 0.35.4 batch_tools.rs protocol. In that
// version `executed` counts reports INCLUDING the failed step, not actions.
// Never infer dispatch from diagnostic text such as "0 step(s) ran".
const actions = new Set(['click','double_click','right_click','set_value','type_text','press_key','hotkey','scroll','drag','move_cursor']);
const observationCodes = new Set(['ambiguous','not_found','not_addressable','still_present','unexpected_state','stale_element_token']);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
// Reads have no effect to be unsure about: nothing was dispatched, so a failure is simply a failed
// read and the turn can carry on. Treating them as unknown actions strands every later tool in the
// turn behind a stop, which is far worse than the read that actually failed. Cursor and capture
// helpers belong here too: moving an agent cursor or cropping a screenshot changes no application
// state, and a bad coordinate used to cost the whole turn.
const reads = new Set(['list_windows', 'get_window_state', 'check_permissions', 'zoom',
  'get_screen_size', 'get_cursor_position', 'get_accessibility_tree', 'get_desktop_state',
  'health_report', 'get_config', 'parse_visual_regions', 'move_cursor']);
export function stepAction(args) {
  const step = args.steps?.[0]; if (!record(step)) return null;
  if (actions.has(step.tool) && record(step.args)) return { name: step.tool, args: step.args };
  const names = Object.keys(step).filter(key => actions.has(key));
  return names.length === 1 && record(step[names[0]]) ? { name: names[0], args: step[names[0]] } : null;
}
function hasStaleTokenDiagnostic(raw) {
  const sc = raw?.structuredContent;
  const step = sc?.steps?.[0];
  const texts = [
    sc?.message,
    sc?.error,
    sc?.refusal?.message,
    step?.message,
    step?.error,
    ...(Array.isArray(raw?.content) ? raw.content.map(item => item?.text) : []),
  ].filter(v => typeof v === 'string').join('\n');
  return /element_token is stale\b/i.test(texts);
}
export function batchFailure(name, args, raw) {
  const unknown = { version: 1, componentRequest: 'returned', action: 'unknown', verification: 'unknown', phase: null, reason: 'result_unknown', nextStep: 'stop', recoverable: false };
  const sc = raw?.structuredContent;
  if (reads.has(name)) return { ...unknown, action: 'not_dispatched', verification: 'not_run', reason: 'read_unavailable', nextStep: 'continue', recoverable: true };
  // A stale snapshot is pre-flight: the action never went. Enter recovering to re-read the window rather than lock the turn.
  // CuaDriver 0.35.4 has two checks (stale_element_token and a message string).
  const directCode = sc?.refusal?.code || sc?.code;
  if (raw?.isError === true && (directCode === 'stale_element_token' || hasStaleTokenDiagnostic(raw)) && (actions.has(name) || name === 'run_steps')) {
    return { ...unknown, phase: 'find', code: 'stale_element_token', action: 'not_dispatched', verification: 'not_run', reason: 'precondition_unmet', nextStep: 'observe_original_target', recoverable: true };
  }
  if (name !== 'run_steps' || raw?.isError !== true || args.steps?.length !== 1 || !record(sc) || sc.refusal || sc.code !== undefined && sc.code !== 'tool_invocation_failed' || sc.ok !== false || sc.total !== 1 || sc.executed !== 1 || sc.failed_step !== 0 || sc.steps?.length !== 1) return unknown;
  const step = args.steps[0], report = sc.steps[0], action = stepAction(args);
  const label = action?.name || (step.wait_for ? 'wait_for' : 'expect');
  if (!record(report) || report.index !== 0 || report.ok !== false || report.tool !== label || typeof report.code !== 'string') return unknown;
  const phase = report.phase;
  if (!['find','wait_for','action','expect'].includes(phase) || phase === 'wait_for' && !step.wait_for || phase === 'expect' && !(Array.isArray(step.expect) && step.expect.length > 0) || ['find','action'].includes(phase) && !action) return unknown;
  const state = { ...unknown, phase, code: report.code };
  if (phase === 'action') return { ...state, reason: 'action_failed' };
  if (phase === 'expect') Object.assign(state, { action: action ? 'returned' : 'not_dispatched', verification: observationCodes.has(report.code) ? 'mismatch' : 'unknown', reason: observationCodes.has(report.code) ? 'observation_mismatch' : 'observation_unavailable' });
  else Object.assign(state, { action: 'not_dispatched', verification: 'not_run', reason: 'precondition_unmet' });
  // Other typed failures (permission, missing target, failed reads, budget, etc.)
  // are not an observation mismatch and must not gain a recovery permission.
  state.recoverable = observationCodes.has(report.code);
  state.nextStep = state.recoverable ? 'observe_original_target' : 'stop';
  return state;
}
export function recoveryTarget(args, raw, approved) {
  const action = stepAction(args), report = raw.structuredContent?.steps?.[0];
  const candidates = [
    { pid: action?.args.pid ?? args.pid, windowId: action?.args.window_id ?? args.window_id },
    { pid: report?.target?.window?.pid ?? raw.structuredContent?.target?.window?.pid, windowId: report?.target?.window?.window_id ?? raw.structuredContent?.target?.window?.window_id },
  ].filter(t => Number.isSafeInteger(t.pid) && t.pid > 0 && Number.isSafeInteger(t.windowId) && t.windowId >= 0);
  const explicit = approved.filter(t => Number.isSafeInteger(t.windowId));
  if (!candidates.length && explicit.length === 1) candidates.push(explicit[0]);
  if (!candidates.length || candidates.some(t => t.pid !== candidates[0].pid || t.windowId !== candidates[0].windowId)) return null;
  const { pid, windowId } = candidates[0];
  const matches = approved.filter(t => t.pid === pid && (t.windowId === undefined || t.windowId === windowId) && typeof t.bundleId === 'string' && t.bundleId && typeof t.launchDate === 'number' && t.launchDate > 0);
  return matches.length === 1 ? { ...matches[0], windowId } : null;
}
const ordered = value => Array.isArray(value) ? value.map(ordered) : record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
export function effectKey(args, target) {
  const action = stepAction(args); if (!action || !target || !Number.isSafeInteger(target.pid) || !Number.isSafeInteger(target.windowId)) return null;
  if (Object.keys(action.args).some(key => ['element_token','element_index','capture_id','target_id'].includes(key))) return null;
  const value = { ...action.args, pid: target.pid, window_id: target.windowId };
  for (const key of ['app','window','session','timeout_ms','delivery_mode']) delete value[key];
  return createHash('sha256').update(JSON.stringify(ordered([action.name, value]))).digest('hex');
}
