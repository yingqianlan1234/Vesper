export const STALL_WATCHDOG_INTERVAL_MS = 2000;
export const STALL_TIMEOUT_MS = 7000;
export const SEEK_STALL_TIMEOUT_MS = 4500;
export const PLAY_START_TIMEOUT_MS = 15000;
export const MAX_AUTO_RECOVERIES_PER_TRACK = 4;
export const AUTO_RECOVERY_WINDOW_MS = 60000;
export const MIN_AUTO_RECOVERY_GAP_MS = 1500;
export const SEEK_RECOVERY_DEBOUNCE_MS = 350;

// Use one clock at a time. An in-flight host wait can be reused across rapid
// focus changes, but must never check playback while the JS interval is active.
export function watchPlaybackClock(check, intervalMs, waitForHost) {
  let stopped = false;
  let pending = false;
  let timer = null;
  const startInterval = () => {
    if (timer != null || stopped) return;
    timer = setInterval(check, intervalMs);
    timer?.unref?.();
  };
  const pollHost = async () => {
    if (pending) return;
    pending = true;
    try {
      while (!stopped && timer == null) {
        try {
          await waitForHost();
        } catch {
          startInterval();
          return;
        }
        if (!stopped && timer == null) check();
      }
    } finally {
      pending = false;
    }
  };
  const syncClock = event => {
    const background = document.hidden || !document.hasFocus();
    if (waitForHost && background) {
      clearInterval(timer);
      timer = null;
      void pollHost();
    } else {
      const switched = timer == null;
      startInterval();
      if (event && !background && (switched || !waitForHost)) check();
    }
  };
  window.addEventListener('focus', syncClock);
  window.addEventListener('blur', syncClock);
  document.addEventListener('visibilitychange', syncClock);
  syncClock();
  return () => {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener('focus', syncClock);
    window.removeEventListener('blur', syncClock);
    document.removeEventListener('visibilitychange', syncClock);
  };
}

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

// A same-position seek can restart the media pipeline without replacing the source.
// Skip live/unseekable media and gaps where the seek could jump to a different range.
export function canReseekBufferedAudio(audio) {
  if (audio.paused || audio.ended || audio.seeking || audio.error || audio.readyState < 3) return false;
  const time = audio.currentTime;
  const contains = (ranges, ahead) => {
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= time && time + ahead < ranges.end(i)) return true;
    }
    return false;
  };
  return time > 0 && contains(audio.buffered, 0.5) && contains(audio.seekable, 0);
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
