// Independent of account, provider and network reporting. This is the entire stored schema:
// { "2026-12-13": 3827000 } — milliseconds of playback per device-local calendar day.
export const LISTENING_DAYS_KEY = 'vesper.listeningDays.v1';
export const WEEKS = 52;
const SAVE_MS = 5000;
const pad = n => String(n).padStart(2, '0');
export const dayKey = date => `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`;

// Construct civil dates, not fixed 24-hour spans (DST, year and month boundaries).
export const shiftDay = (date, n) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
export const monday = date => shiftDay(date, -((date.getDay() + 6) % 7));

function readDays(storage) {
  const raw = storage.getItem(LISTENING_DAYS_KEY);
  const days = raw === null ? {} : JSON.parse(raw);
  if (!days || typeof days !== 'object' || Array.isArray(days)) throw Error('Invalid listening days');
  return Object.fromEntries(Object.entries(days).filter(([date, ms]) =>
    /^\d{4}-\d\d-\d\d$/.test(date) && Number.isSafeInteger(ms) && ms > 0 && ms <= 26 * 3600000));
}

export function createListeningDays(getStorage = () => window.localStorage) {
  let saved = {};
  let pending = {};
  let failed = false;
  let lastSave = 0;
  let fraction = 0;
  const listeners = new Set();
  try { saved = readDays(getStorage()); } catch { failed = true; }

  // Publish only to the open report, not the whole player on each timeupdate.
  let state = { days: saved, failed };
  function publish() {
    const days = { ...saved };
    for (const [date, ms] of Object.entries(pending)) days[date] = (days[date] || 0) + ms;
    state = { days, failed };
    listeners.forEach(fn => fn());
  }

  function flush() {
    if (!failed && !Object.keys(pending).length) return;
    lastSave = performance.now();
    try {
      // Merge only unsaved deltas, even after a temporary read or write failure.
      const storage = getStorage();
      const next = readDays(storage);
      if (Object.keys(pending).length) {
        const first = dayKey(shiftDay(monday(new Date()), -7 * (WEEKS - 1)));
        for (const [date, ms] of Object.entries(pending)) next[date] = (next[date] || 0) + ms;
        for (const date of Object.keys(next)) if (date < first) delete next[date];
        storage.setItem(LISTENING_DAYS_KEY, JSON.stringify(next));
      }
      saved = next;
      pending = {};
      failed = false;
    } catch {
      failed = true;
    }
    publish();
  }

  function credit(end, duration, now) {
    const ms = Math.floor(duration + fraction);
    fraction += duration - ms;
    let changed = false;
    for (let start = end - ms; start < end;) {
      const date = new Date(start);
      const key = dayKey(date);
      const until = Math.min(end, shiftDay(date, 1).getTime());
      const previous = (saved[key] || 0) + (pending[key] || 0);
      pending[key] = (pending[key] || 0) + (until - start);
      changed ||= !previous || Math.floor(previous / 1000) !== Math.floor((previous + until - start) / 1000);
      start = until;
    }
    if (now - lastSave >= SAVE_MS) flush();
    else if (changed) publish();
  }

  function attach(audio) {
    let anchor = null;
    lastSave = performance.now();
    const point = () => ({
      time: performance.now(), date: Date.now(), media: audio.currentTime,
      rate: audio.playbackRate, src: audio.currentSrc || audio.src,
    });
    const resume = () => {
      anchor = audio.paused || audio.seeking || audio.readyState < 3 ? null : point();
    };
    const sample = () => {
      if (!anchor) return;
      if (audio.seeking) { anchor = null; return; }
      const prev = anchor;
      anchor = point();
      const elapsed = anchor.time - prev.time;
      const played = (anchor.media - prev.media) * 1000 / prev.rate;
      // Hidden players may receive sparse events. Require corroborating clocks; never
      // count a seek, a wall-clock jump, a suspended machine or a stationary playhead.
      if (anchor.src !== prev.src || !(elapsed > 0 && elapsed <= 75000) ||
          Math.abs(anchor.date - prev.date - elapsed) > 1500 ||
          !(played > 0 && played <= elapsed + 250) || (elapsed > 5000 && played < elapsed - 500)) return;
      // Carry small media-clock jitter instead of losing a few ms at every event.
      const wall = elapsed + (prev.wallRest || 0);
      const media = played + (prev.mediaRest || 0);
      const valid = Math.min(wall, media);
      anchor.wallRest = Math.min(100, wall - valid);
      anchor.mediaRest = Math.min(100, media - valid);
      credit(anchor.date, valid, anchor.time);
    };
    const checkpoint = () => { sample(); flush(); };
    const reset = () => { anchor = null; flush(); };
    const stop = () => { sample(); reset(); };
    const events = {
      playing: resume, seeked: resume,
      timeupdate: () => { if (!audio.paused) sample(); },
      ratechange: () => { if (anchor) { sample(); resume(); } },
      pause: stop, waiting: stop, ended: stop, error: stop,
      stalled: () => { if (audio.readyState < 3) stop(); },
      seeking: reset, emptied: reset, loadstart: reset,
    };
    for (const [type, fn] of Object.entries(events)) audio.addEventListener(type, fn);
    document.addEventListener('visibilitychange', checkpoint);
    window.addEventListener('pagehide', checkpoint);
    return () => {
      for (const [type, fn] of Object.entries(events)) audio.removeEventListener(type, fn);
      document.removeEventListener('visibilitychange', checkpoint);
      window.removeEventListener('pagehide', checkpoint);
      stop();
    };
  }

  return {
    attach,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    getSnapshot: () => state,
  };
}
