export const STALL_WATCHDOG_INTERVAL_MS = 2000;
export const STALL_TIMEOUT_MS = 7000;
export const SEEK_STALL_TIMEOUT_MS = 4500;
export const PLAY_START_TIMEOUT_MS = 15000;
export const MAX_AUTO_RECOVERIES_PER_TRACK = 2;
export const AUTO_RECOVERY_WINDOW_MS = 60000;
export const MIN_AUTO_RECOVERY_GAP_MS = 1500;
export const SEEK_RECOVERY_DEBOUNCE_MS = 350;

export function isAudioStreamBroken(audioEl, streamBrokenFlag = false) {
  if (streamBrokenFlag) return true;
  if (!audioEl) return false;
  if (audioEl.error != null) return true;
  return Boolean(audioEl.getAttribute?.('src')) && audioEl.networkState === 3;
}

export function clampResumePosition(position, duration) {
  const pos = Number.isFinite(position) && position > 0 ? position : 0;
  if (Number.isFinite(duration) && duration > 1) {
    return Math.min(pos, Math.max(0, duration - 0.5));
  }
  return pos;
}

export function createRecoveryTracker() {
  return { key: '', attempts: [], lastAt: 0 };
}

export function resetRecoveryTracker(tracker, key = '') {
  if (!tracker) return;
  tracker.key = key;
  tracker.attempts = [];
  tracker.lastAt = 0;
}

export function canRecordAutoRecovery(
  tracker,
  key,
  now = Date.now(),
  {
    maxAttempts = MAX_AUTO_RECOVERIES_PER_TRACK,
    windowMs = AUTO_RECOVERY_WINDOW_MS,
    minGapMs = MIN_AUTO_RECOVERY_GAP_MS,
  } = {}
) {
  if (!tracker || !key) return false;
  if (tracker.key !== key) return true;
  const recent = tracker.attempts.filter(at => now - at < windowMs);
  tracker.attempts = recent;
  if (tracker.lastAt > 0 && now - tracker.lastAt < minGapMs) return false;
  return recent.length < maxAttempts;
}

export function recordAutoRecovery(
  tracker,
  key,
  now = Date.now(),
  { windowMs = AUTO_RECOVERY_WINDOW_MS } = {}
) {
  if (!tracker || !key) return 0;
  if (tracker.key !== key) {
    resetRecoveryTracker(tracker, key);
  }
  const recent = tracker.attempts.filter(at => now - at < windowMs);
  recent.push(now);
  tracker.attempts = recent;
  tracker.lastAt = now;
  return recent.length;
}

export function shouldTriggerStallRecovery({
  paused,
  ended,
  seeking,
  buffering,
  readyState,
  currentTime,
  lastTime,
  lastProgressAt,
  seekAt,
  now = Date.now(),
  stallTimeoutMs = STALL_TIMEOUT_MS,
  seekStallTimeoutMs = SEEK_STALL_TIMEOUT_MS,
}) {
  if (paused || ended) return false;
  const cur = Number.isFinite(currentTime) ? currentTime : 0;
  const prev = Number.isFinite(lastTime) ? lastTime : 0;
  if (Math.abs(cur - prev) >= 0.05) return false;
  if (
    seekAt > 0 &&
    now - seekAt >= seekStallTimeoutMs &&
    (seeking || buffering || readyState < 3 || now - lastProgressAt >= seekStallTimeoutMs)
  ) {
    return true;
  }
  if (lastProgressAt > 0 && now - lastProgressAt >= stallTimeoutMs) {
    return true;
  }
  return false;
}
