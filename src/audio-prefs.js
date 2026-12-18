export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2];
export const SLEEP_OPTIONS = [
  { id: 'off', label: '关' },
  { id: '15', label: '15 分' },
  { id: '30', label: '30 分' },
  { id: '60', label: '60 分' },
  { id: 'track', label: '播完本首' },
];

export const AUDIO_PREFS_STORAGE_KEY = 'vesper.audioPrefs.v1';

export const STAGE_STYLES = Object.freeze({
  classic: '经典', curtain: '潮幕', score: '潮声谱', folds: '风折页',
  glow: '取色光场', poem: '诗笺', orbit: '星轨',
});

const stageStyle = value => typeof value === 'string' && Object.hasOwn(STAGE_STYLES, value) ? value : 'classic';

export const DEFAULT_AUDIO_PREFS = Object.freeze({
  stageStyle: 'classic',
  smoothFadeIn: true,
  autoOpenStageOnPlay: true,
  outputDeviceId: '',
});

export function loadAudioPrefs(storage = globalThis?.localStorage) {
  try {
    const raw = storage?.getItem?.(AUDIO_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_PREFS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_AUDIO_PREFS };
    return {
      stageStyle: stageStyle(parsed.stageStyle),
      smoothFadeIn: parsed.smoothFadeIn !== false,
      autoOpenStageOnPlay: parsed.autoOpenStageOnPlay !== false,
      outputDeviceId: typeof parsed.outputDeviceId === 'string' ? parsed.outputDeviceId.slice(0, 256) : '',
    };
  } catch {
    return { ...DEFAULT_AUDIO_PREFS };
  }
}

export function saveAudioPrefs(prefs, storage = globalThis?.localStorage) {
  const normalized = {
    stageStyle: stageStyle(prefs?.stageStyle),
    smoothFadeIn: prefs?.smoothFadeIn !== false,
    autoOpenStageOnPlay: prefs?.autoOpenStageOnPlay !== false,
    outputDeviceId: typeof prefs?.outputDeviceId === 'string' ? prefs.outputDeviceId.slice(0, 256) : '',
  };
  try {
    storage?.setItem?.(AUDIO_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {}
  return normalized;
}

export function supportsAudioOutputSelection(audioEl) {
  return Boolean(audioEl && typeof audioEl.setSinkId === 'function');
}

export async function listAudioOutputDevices(nav = globalThis?.navigator) {
  if (!nav?.mediaDevices || typeof nav.mediaDevices.enumerateDevices !== 'function') {
    return { supported: false, devices: [] };
  }
  try {
    const all = await nav.mediaDevices.enumerateDevices();
    const devices = all
      .filter(d => d && d.kind === 'audiooutput')
      .map((d, idx) => ({
        deviceId: d.deviceId || '',
        label: d.label || (d.deviceId === 'default' || !d.deviceId ? '系统默认输出' : `音频输出设备 ${idx + 1}`),
      }));
    return { supported: true, devices };
  } catch {
    return { supported: false, devices: [] };
  }
}

export async function applyAudioOutputDevice(audioEl, deviceId) {
  if (!supportsAudioOutputSelection(audioEl)) {
    return { ok: false, unsupported: true, error: '当前运行环境不支持切换音频输出设备' };
  }
  try {
    await audioEl.setSinkId(typeof deviceId === 'string' ? deviceId : '');
    return { ok: true, unsupported: false, error: '' };
  } catch (err) {
    return {
      ok: false,
      unsupported: false,
      error: err?.message || '无法切换到选定音频输出设备',
    };
  }
}

export function runSmoothFadeIn(audioEl, targetVolume, enabled, durationMs = 140, onFinish) {
  const target = Math.max(0, Math.min(1, Number(targetVolume) || 0));
  if (
    !enabled ||
    !audioEl ||
    target <= 0.02 ||
    (typeof document !== 'undefined' && document.hidden) ||
    typeof globalThis.requestAnimationFrame !== 'function' ||
    typeof globalThis.cancelAnimationFrame !== 'function' ||
    (typeof globalThis.matchMedia === 'function' &&
      globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ) {
    if (audioEl) audioEl.volume = target;
    onFinish?.();
    return () => {};
  }

  let cancelled = false;
  let rafId = null;
  const startVolume = Math.max(0.02, target * 0.08);
  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  audioEl.volume = startVolume;

  const step = now => {
    if (cancelled) return;
    const elapsed = Math.max(0, (typeof now === 'number' ? now : Date.now()) - startTime);
    const t = Math.min(1, elapsed / durationMs);
    if (t >= 1) {
      cancelled = true;
      rafId = null;
      audioEl.volume = target;
      onFinish?.();
      return;
    }
    const eased = 1 - (1 - t) ** 2;
    audioEl.volume = startVolume + (target - startVolume) * eased;
    rafId = globalThis.requestAnimationFrame(step);
  };

  rafId = globalThis.requestAnimationFrame(step);
  return () => {
    cancelled = true;
    if (rafId != null) globalThis.cancelAnimationFrame(rafId);
    rafId = null;
  };
}
