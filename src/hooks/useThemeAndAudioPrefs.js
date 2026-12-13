import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { coverUrl } from '../cover.js';
import { cachedAccent, extractAccent, lyricPaletteStyle } from '../accent.js';
import { accentFor } from '../utils/format.js';
import { loadLocalCover } from '../local-cover-cache.js';
import {
  loadAudioPrefs,
  saveAudioPrefs,
  supportsAudioOutputSelection,
  listAudioOutputDevices,
  applyAudioOutputDevice,
  runSmoothFadeIn,
} from '../audio-prefs.js';
import {
  loadThemePrefs,
  saveThemePrefs,
  applyThemePrefsToDocument,
} from '../theme-prefs.js';
import { validHexColor } from './useDesktopControls.js';

if (typeof window !== 'undefined') window.__extractAccent = extractAccent;

/**
 * 封装主题外观、环境波浪速率、封面漫反射取色、音频输出设备、平滑淡入、倍速与睡眠定时。
 */
export function useThemeAndAudioPrefs({
  audio,
  settings,
  song,
  songRef,
  activeRef,
  playing,
  canLocalCover,
  local,
  update,
  onAccentChange,
}) {
  // 睡眠定时（纯前端实用辅助，单次定时器驱动）
  const [sleepMode, setSleepMode] = useState('off');
  const sleepRef = useRef({ mode: 'off', timer: null });

  const [audioPrefs, setAudioPrefs] = useState(() => loadAudioPrefs());
  const audioPrefsRef = useRef(audioPrefs);
  const [audioOutputSupported, setAudioOutputSupported] = useState(false);
  const [audioOutputDevices, setAudioOutputDevices] = useState([]);
  const [audioOutputError, setAudioOutputError] = useState('');
  const fadeActiveRef = useRef(false);
  const cancelFadeRef = useRef(null);

  const [themePrefs, setThemePrefs] = useState(() => loadThemePrefs());
  const ambientLayerRef = useRef(null);
  const ambientRateRef = useRef({ rate: 0.38, initialized: false, rafId: null });
  const currentAccentRef = useRef('#F2A65A');

  const onAccentChangeRef = useRef(onAccentChange);
  onAccentChangeRef.current = onAccentChange;

  // 睡眠定时控制：仅使用单次 setTimeout 或 onEnded 触发，无高频轮询
  const selectSleepMode = nextMode => {
    if (sleepRef.current.timer) {
      clearTimeout(sleepRef.current.timer);
      sleepRef.current.timer = null;
    }
    sleepRef.current.mode = nextMode;
    setSleepMode(nextMode);
    if (nextMode === '15' || nextMode === '30' || nextMode === '60') {
      const minutes = Number(nextMode);
      sleepRef.current.timer = setTimeout(() => {
        sleepRef.current.timer = null;
        sleepRef.current.mode = 'off';
        setSleepMode('off');
        if (audio.current && !audio.current.paused) audio.current.pause();
        const curProvider = songRef.current?.provider || activeRef.current;
        update(curProvider, { message: `睡眠定时（${minutes} 分钟）已到，已暂停播放` });
      }, minutes * 60 * 1000);
    }
  };

  useEffect(
    () => () => {
      if (sleepRef.current.timer) clearTimeout(sleepRef.current.timer);
    },
    []
  );

  const refreshAudioOutputDevices = async () => {
    const res = await listAudioOutputDevices();
    setAudioOutputDevices(res.devices);
    return res;
  };

  const handleToggleSmoothFadeIn = nextEnabled => {
    const savedPrefs = saveAudioPrefs({
      ...audioPrefsRef.current,
      smoothFadeIn: Boolean(nextEnabled),
    });
    audioPrefsRef.current = savedPrefs;
    setAudioPrefs(savedPrefs);
  };

  const handleToggleAutoOpenStage = nextEnabled => {
    const savedPrefs = saveAudioPrefs({
      ...audioPrefsRef.current,
      autoOpenStageOnPlay: Boolean(nextEnabled),
    });
    audioPrefsRef.current = savedPrefs;
    setAudioPrefs(savedPrefs);
  };

  const handleSelectOutputDevice = async deviceId => {
    setAudioOutputError('');
    const result = await applyAudioOutputDevice(audio.current, deviceId);
    if (!result.ok && !result.unsupported) {
      setAudioOutputError(result.error);
      return;
    }
    const savedPrefs = saveAudioPrefs({
      ...audioPrefsRef.current,
      outputDeviceId: deviceId || '',
    });
    audioPrefsRef.current = savedPrefs;
    setAudioPrefs(savedPrefs);
  };

  const handleChangeTheme = themeId => {
    setThemePrefs(prev => saveThemePrefs({ ...prev, theme: themeId }));
  };

  const handleChangeAmbient = ambientId => {
    setThemePrefs(prev => saveThemePrefs({ ...prev, ambient: ambientId }));
  };

  const stopSmoothFade = ({ restoreVolume = true } = {}) => {
    if (cancelFadeRef.current) {
      const cancel = cancelFadeRef.current;
      cancelFadeRef.current = null;
      cancel();
    }
    if (fadeActiveRef.current) {
      fadeActiveRef.current = false;
      if (restoreVolume && audio.current) {
        audio.current.volume = settings.current.volume;
      }
    }
  };

  const triggerSmoothFade = targetVol => {
    stopSmoothFade({ restoreVolume: false });
    if (!audioPrefsRef.current.smoothFadeIn || !audio.current || audio.current.muted) return;
    fadeActiveRef.current = true;
    const cancel = runSmoothFadeIn(audio.current, targetVol, true, 140);
    cancelFadeRef.current = () => {
      cancel();
      fadeActiveRef.current = false;
    };
    setTimeout(() => {
      if (cancelFadeRef.current) {
        cancelFadeRef.current = null;
        fadeActiveRef.current = false;
        if (audio.current && !audio.current.muted) {
          audio.current.volume = Math.max(0, Math.min(1, Number(targetVol) || 0));
        }
      }
    }, 180);
  };

  useEffect(() => {
    const syncHidden = () => {
      document.documentElement.dataset.hidden = document.hidden ? 'true' : 'false';
    };
    syncHidden();
    document.addEventListener('visibilitychange', syncHidden);
    return () => {
      document.removeEventListener('visibilitychange', syncHidden);
      delete document.documentElement.dataset.hidden;
    };
  }, []);

  useEffect(() => {
    applyThemePrefsToDocument(themePrefs);
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      Promise.resolve(invoke('window_theme_sync', { theme: themePrefs.theme })).catch(() => {});
    }
  }, [themePrefs]);

  // 音频输出设备初始化与清理淡入
  useEffect(() => {
    const el = audio.current;
    const supported = supportsAudioOutputSelection(el);
    setAudioOutputSupported(supported);
    if (supported) {
      void listAudioOutputDevices().then(res => setAudioOutputDevices(res.devices));
      if (audioPrefsRef.current.outputDeviceId) {
        void applyAudioOutputDevice(el, audioPrefsRef.current.outputDeviceId);
      }
    }
    return () => {
      stopSmoothFade({ restoreVolume: false });
    };
  }, []);

  // 封面漫反射取色：一次性离屏取色，仅写入根节点 CSS 变量，不进 React state
  useLayoutEffect(() => {
    const root = document.documentElement;
    const applyLyrics = c => {
      for (const [name, value] of Object.entries(lyricPaletteStyle(c))) root.style.setProperty(name, value);
    };
    const apply = c => {
      applyLyrics(c);
      let nextAccent = '#F2A65A';
      if (c && c.a) {
        nextAccent = validHexColor(c.a);
        root.style.setProperty('--nr-glow', c.a);
        root.style.setProperty('--lw-a', c.a);
        root.style.setProperty('--lw-on', c.on);
        root.dataset.accent = c.monochrome ? 'mono' : 'color';
      } else {
        const fb = accentFor(song);
        nextAccent = validHexColor(fb);
        root.style.setProperty('--nr-glow', fb);
        root.style.setProperty('--lw-a', fb);
        root.style.setProperty('--lw-on', '#161C26');
        root.dataset.accent = 'fallback';
      }
      if (currentAccentRef.current !== nextAccent) {
        currentAccentRef.current = nextAccent;
        onAccentChangeRef.current?.();
      }
    };
    const directSrc = coverUrl(song, 500);
    if (directSrc) {
      root.dataset.accentSrc = directSrc;
      const cached = cachedAccent(directSrc);
      if (cached) {
        apply(cached === 'fail' ? null : cached);
        return undefined;
      }
      applyLyrics(null);
      let live = true;
      extractAccent(directSrc).then(c => {
        if (live) apply(c);
      });
      return () => {
        live = false;
      };
    }
    if (song?.provider === 'local' && song?.id && canLocalCover) {
      let live = true;
      root.dataset.accentSrc = '';
      apply(null);
      void loadLocalCover(String(song.id), id => local.getCover(id)).then(dataUrl => {
        if (!live) return;
        if (!dataUrl) {
          root.dataset.accentSrc = '';
          apply(null);
          return;
        }
        root.dataset.accentSrc = dataUrl;
        extractAccent(dataUrl).then(c => {
          if (live) apply(c);
        });
      });
      return () => {
        live = false;
      };
    }
    root.dataset.accentSrc = '';
    apply(null);
    return undefined;
  }, [song, canLocalCover, local]);

  // Ease only the ambient animation clocks, not the whole player or its audio.
  useEffect(() => {
    const state = ambientRateRef.current;
    const layer = ambientLayerRef.current;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const targetRate = playing ? 1 : 0.38;
    const stop = () => {
      if (state.rafId !== null) globalThis.cancelAnimationFrame?.(state.rafId);
      state.rafId = null;
    };

    const sync = (snap = false) => {
      stop();
      if (themePrefs.ambient === 'off' || motion?.matches || document.hidden ||
        typeof layer?.getAnimations !== 'function') {
        state.rate = targetRate;
        state.initialized = false;
        return;
      }

      // Snapshot only decorative loops. Re-querying every frame can force style
      // work and could also retime a CSS transition that just started.
      const tracks = layer.getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getTiming?.()?.iterations === Infinity);
      const apply = rate => {
        state.rate = rate;
        for (const animation of tracks) {
          if (animation.playbackRate === rate) continue;
          if (typeof animation.updatePlaybackRate === 'function') animation.updatePlaybackRate(rate);
          else animation.playbackRate = rate;
        }
      };

      const from = state.rate;
      const ease = state.initialized && !snap && tracks.length > 0 &&
        typeof globalThis.requestAnimationFrame === 'function' &&
        typeof globalThis.cancelAnimationFrame === 'function' &&
        Math.abs(targetRate - from) > 0.005;
      state.initialized = tracks.length > 0;
      if (!ease) {
        apply(targetRate);
        return;
      }

      let started;
      const step = now => {
        started ??= now;
        const t = Math.min(1, (now - started) / 520);
        apply(from + (targetRate - from) * (1 - (1 - t) ** 3));
        state.rafId = t < 1 ? globalThis.requestAnimationFrame(step) : null;
      };
      state.rafId = globalThis.requestAnimationFrame(step);
    };

    sync();
    const onEnvironmentChange = () => sync(true);
    document.addEventListener('visibilitychange', onEnvironmentChange);
    motion?.addEventListener?.('change', onEnvironmentChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onEnvironmentChange);
      motion?.removeEventListener?.('change', onEnvironmentChange);
    };
  }, [playing, themePrefs.ambient]);

  return {
    sleepMode,
    setSleepMode,
    sleepRef,
    selectSleepMode,
    audioPrefs,
    audioPrefsRef,
    audioOutputSupported,
    audioOutputDevices,
    audioOutputError,
    fadeActiveRef,
    refreshAudioOutputDevices,
    handleToggleSmoothFadeIn,
    handleToggleAutoOpenStage,
    handleSelectOutputDevice,
    stopSmoothFade,
    triggerSmoothFade,
    themePrefs,
    ambientLayerRef,
    handleChangeTheme,
    handleChangeAmbient,
    currentAccentRef,
  };
}
