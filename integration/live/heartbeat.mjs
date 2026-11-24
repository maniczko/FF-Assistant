/** FF-108: metadata-only child liveness. This is NOT an indication Fireflies is connected. */
export function createHeartbeatReporter({ emit, getStatus, intervalMs = 5000,
  scheduler = {setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval} } = {}) {
  if (typeof emit !== 'function' || typeof getStatus !== 'function') throw TypeError('invalid_heartbeat_observer');
  if (!Number.isInteger(intervalMs) || intervalMs < 250 || intervalMs > 60000) throw RangeError('invalid_heartbeat_interval');
  if (typeof scheduler?.setInterval !== 'function' || typeof scheduler?.clearInterval !== 'function') throw TypeError('invalid_scheduler');
  let timer = null;
  let count = 0;
  let stopped = false;
  return Object.freeze({
    start() {
      if (stopped || timer !== null) return false;
      timer = scheduler.setInterval(() => {
        if (stopped) return;
        const sessionStatus = getStatus();
        const allowed = ['idle','connected','connecting','reconnecting','degraded','error','stopped'];
        emit(Object.freeze({type:'session.heartbeat',count:++count,
          sessionStatus:allowed.includes(sessionStatus) ? sessionStatus : 'error'}));
      }, intervalMs);
      timer?.unref?.(); // Timer must not keep a stopped worker alive.
      return true;
    },
    stop() { if (stopped) return; stopped = true; if (timer !== null) scheduler.clearInterval(timer); timer = null; },
    get running() {return !stopped && timer !== null;}
  });
}
