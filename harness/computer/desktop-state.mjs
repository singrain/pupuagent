// Resource expiry is recoverable; a user's stop or an uncertain action is not.
const renewable = new Set(['lease_expired', 'idle_expired', 'operation_limit']);
export function desktopState(reason, { dispatched = false, returned = false } = {}) {
  return { version: 1, phase: renewable.has(reason) ? 'expired' : 'stopped', reason,
    canRenew: renewable.has(reason) && !dispatched, dispatched, result: returned ? 'returned' : dispatched ? 'unknown' : 'not_dispatched' };
}
export function desktopStopError(state, message = '本轮电脑操作已停止，不会重新执行。') {
  const error = new Error(`${message}\n${JSON.stringify({ desktop: state })}`);
  error.code = `DESKTOP_${state.reason.toUpperCase()}`; error.desktop = state; return error;
}
export function taskSuspension(error) {
  const seen = new Set();
  for (let e = error; e && !seen.has(e); e = e.cause) {
    seen.add(e); if (e.taskSuspended) return e;
  }
  return null;
}

export function driverDisconnected(error) {
  const seen = new Set();
  for (let e = error; e && !seen.has(e); e = e.cause) {
    seen.add(e);
    if (['DESKTOP_NOT_CONNECTED', 'DESKTOP_DRIVER_START_FAILED', 'ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(e.code || e.message) || e.code === -32000 && /connection closed/i.test(e.message || '')) return true;
  }
  return false;
}
