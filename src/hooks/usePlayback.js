import { playbackSession, resolveOnline } from '../playback-session.js';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { lyricIndexAt, parseSongLyrics } from '../lyrics.js';
import { isNeteaseCatalogListen } from '../listening.js';
import { createLocalQueueWriter, localQueueSnapshot } from '../local-queue-snapshot.js';
import { installMediaSession, updateMediaSession } from '../media-session.js';
import {
  makeFmState,
  makePlaybackState,
  restorePlaybackState,
  makeQqPlaybackState,
  restoreQqPlaybackState,
  nextIndex,
  manualIndex,
  PLAYBACK_MODES,
  queueMode,
  recordShuffleTrack,
  reorderQueueTracks,
  shuffleStep,
} from '../playback-state.js';
import { qqLocalHandle } from '../utils/format.js';
import { hydrateCustomTrack } from '../custom-playlists.js';
import { interludeContext, isStop, markStop, retainStop, sameTrack } from '../queue-plans.js';
import { createLyricIndexStore } from '../lyric-store.js';
import {
  STALL_WATCHDOG_INTERVAL_MS,
  STALL_TIMEOUT_MS,
  SEEK_STALL_TIMEOUT_MS,
  PLAY_START_TIMEOUT_MS,
  MAX_AUTO_RECOVERIES_PER_TRACK,
  AUTO_RECOVERY_WINDOW_MS,
  MIN_AUTO_RECOVERY_GAP_MS,
  SEEK_RECOVERY_DEBOUNCE_MS,
  isAudioStreamBroken,
  clampResumePosition,
  createRecoveryTracker,
  resetRecoveryTracker,
  canRecordAutoRecovery,
  recordAutoRecovery,
  canReseekBufferedAudio,
  watchPlaybackClock,
  shouldTriggerStallRecovery,
} from '../playback-recovery.js';

const MAX_AUTO_PLAYLIST_TRACKS = 1000;
const MAX_AUTO_PLAYLIST_SNAPSHOT_BYTES = 4 * 1024 * 1024 - 1024;
const queueOrigin = Symbol('queueOrigin');
const queueShuffle = Symbol('queueShuffle');
const unavailable = Symbol('unavailable');

const isUnavailableResource = error => {
  const code = error?.code ?? error?.kind;
  const message = String(error?.message || error || '');
  if (['network', 'timeout', 'cancelled', 'auth'].includes(code) ||
      /网络|超时|已取消|已过期|账号已变化|network|timeout|cancelled/i.test(message)) return false;
  return ['upstream', 'permission', 104003, '104003'].includes(code) ||
    /104003|未获取到播放资源|未获取到本地音频地址|未返回播放地址|无版权|无权益|版权限制|绿钻/.test(message);
};

/**
 * 封装唯一 <audio> 播放引擎、失败回滚、跨源队列管理、三源播放状态保存/恢复、
 * 歌词同步与精准唤醒定时器以及 MediaSession 集成。
 */
export function usePlayback({
  getProvider,
  capabilities,
  platformFlavor,
  canLocalLibrary,
  local,
  latestRequest,
  activeProvider,
  activeRef,
  workRef,
  update,
  mixedQueueRef,
  setMixedQueue,
  setView,
  listening,
  prepareNeteaseFirstStream,
  sampleListening,
  fm,
  identity,
  errorText,
  playbackDepsRef,
}) {
  const [mode, setMode] = useState('sequential');
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const settings = useRef({ mode: 'sequential', volume: 1, muted: false });
  const [playbackRate, setPlaybackRate] = useState(1);

  const saved = useRef({
    normal: null,
    fm: null,
    current: null,
    timer: null,
    progressProvider: null,
    retryProviders: new Set(),
    chain: Promise.resolve(),
    resume: null,
  });
  const qqSaved = useRef({ queue: null, fm: null, currentKind: null, position: 0, resume: null, cleared: false });
  const localSaved = useRef({ resume: null, position: 0, cleared: false, writer: null });
  const providerSettings = useRef({ netease: null, qqmusic: null, local: null });

  const [song, setSong] = useState(null);
  const [playing, setPlayingRaw] = useState(false);
  const [buffering, setBufferingRaw] = useState(false);
  const playingRef = useRef(false);
  const bufferingRef = useRef(false);
  const setPlaying = value => {
    const next = typeof value === 'function' ? Boolean(value(playingRef.current)) : Boolean(value);
    playingRef.current = next;
    setPlayingRaw(next);
  };
  const setBuffering = value => {
    const next = typeof value === 'function' ? Boolean(value(bufferingRef.current)) : Boolean(value);
    bufferingRef.current = next;
    setBufferingRaw(next);
  };
  const [restoredProgress, setRestoredProgress] = useState(null);
  const [trackQuality, setTrackQuality] = useState(null);
  const [lyrics, setLyrics] = useState([]);
  const lyricsRef = useRef([]);
  const lyricIndexStoreRef = useRef(null);
  if (!lyricIndexStoreRef.current) lyricIndexStoreRef.current = createLyricIndexStore(-1);
  const lyricIndexStore = lyricIndexStoreRef.current;
  const lyricIndexRef = useRef(-1);
  const [lyricStatus, setLyricStatus] = useState('idle');
  const [showQueue, setShowQueue] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const clearFocus = useRef(false);

  const audio = useRef(null);
  const songRef = useRef(null);
  const resumedLyric = useRef(null);
  const pendingPlay = useRef(null);
  const queueAdvance = useRef(null);
  const [skipNotice, setSkipNotice] = useState('');
  const rollbackRef = useRef(null);
  const stopRef = useRef(null);
  const [stopPlan, setStopPlan] = useState(null);
  const playback = useRef(latestRequest());
  const playlistFill = useRef(latestRequest());
  const fillingPlaylist = useRef(null);

  const streamBrokenRef = useRef(false);
  const recoveringRef = useRef(false);
  const retryWaitRef = useRef(null);
  const cancelRecovery = () => {
    retryWaitRef.current?.(false);
    recoveringRef.current = false;
  };
  const waitForRetry = delay => new Promise(resolve => {
    const finish = retry => {
      clearTimeout(timer);
      window.removeEventListener('online', wake);
      retryWaitRef.current = null;
      resolve(retry);
    };
    const wake = () => finish(true);
    const timer = setTimeout(wake, delay);
    retryWaitRef.current = finish;
    window.addEventListener('online', wake);
  });
  const playWantedRef = useRef(false);
  const recoveryTrackerRef = useRef(createRecoveryTracker());
  const progressWatchRef = useRef({ time: 0, at: 0, seekAt: 0, targetTime: null });
  const pendingSeekTimerRef = useRef(null);
  const pendingSeekTargetRef = useRef(null);
  const playTimeoutRef = useRef(null);

  const getRecoveryTimings = () => {
    const override =
      typeof globalThis !== 'undefined' && globalThis.__VESPER_RECOVERY_TIMINGS__
        ? globalThis.__VESPER_RECOVERY_TIMINGS__
        : null;
    return {
      intervalMs: override?.intervalMs ?? STALL_WATCHDOG_INTERVAL_MS,
      stallTimeoutMs: override?.stallTimeoutMs ?? STALL_TIMEOUT_MS,
      seekStallTimeoutMs: override?.seekStallTimeoutMs ?? SEEK_STALL_TIMEOUT_MS,
      playStartTimeoutMs: override?.playStartTimeoutMs ?? PLAY_START_TIMEOUT_MS,
      maxAttempts: override?.maxAttempts ?? MAX_AUTO_RECOVERIES_PER_TRACK,
      windowMs: override?.windowMs ?? AUTO_RECOVERY_WINDOW_MS,
      minGapMs: override?.minGapMs ?? MIN_AUTO_RECOVERY_GAP_MS,
      seekDebounceMs: override?.seekDebounceMs ?? SEEK_RECOVERY_DEBOUNCE_MS,
    };
  };

  const clearPlayTimeout = () => {
    if (playTimeoutRef.current) {
      clearTimeout(playTimeoutRef.current);
      playTimeoutRef.current = null;
    }
  };

  const clearPendingSeek = () => {
    if (pendingSeekTimerRef.current) {
      clearTimeout(pendingSeekTimerRef.current);
      pendingSeekTimerRef.current = null;
    }
    pendingSeekTargetRef.current = null;
  };

  const resetPlaybackWatch = (trackKey = '', initialTime = 0) => {
    clearPendingSeek();
    clearPlayTimeout();
    streamBrokenRef.current = false;
    cancelRecovery();
    progressWatchRef.current = { time: initialTime || 0, at: Date.now(), seekAt: 0, targetTime: null };
    if (trackKey !== recoveryTrackerRef.current.key) {
      resetRecoveryTracker(recoveryTrackerRef.current, trackKey);
    }
  };

  const playAudioWithTimeout = (target, valid) => withPlaybackTimeout(target.play(), valid);

  const withPlaybackTimeout = (playPromise, isStillValid) => {
    clearPlayTimeout();
    const { playStartTimeoutMs } = getRecoveryTimings();
    if (!playStartTimeoutMs || playStartTimeoutMs <= 0) return playPromise;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (playTimeoutRef.current === timer) playTimeoutRef.current = null;
        if (!isStillValid || isStillValid()) {
          reject(Error('音频播放启动超时'));
        } else {
          resolve();
        }
      }, playStartTimeoutMs);
      timer?.unref?.();
      playTimeoutRef.current = timer;
      Promise.resolve(playPromise).then(
        val => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (playTimeoutRef.current === timer) playTimeoutRef.current = null;
          resolve(val);
        },
        err => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (playTimeoutRef.current === timer) playTimeoutRef.current = null;
          reject(err);
        }
      );
    });
  };

  const lxRef = useRef(null);
  const stopLx = () => {
    const lx = lxRef.current;
    if (!lx) return;
    if (lx.streaming || !lx.committed) streamBrokenRef.current = true;
    if (!lx.committed) audio.current?.pause();
    lx.cancel();
    lxRef.current = null;
  };
  const nextPlayback = () => {
    stopLx();
    return playback.current.next();
  };
  const pluginAudio = useRef(null);
  useEffect(() => () => {
    if (pluginAudio.current) URL.revokeObjectURL(pluginAudio.current);
  }, []);
  const attachStream = (element, stream) => {
    if (stream instanceof Blob) {
      if (pluginAudio.current) URL.revokeObjectURL(pluginAudio.current);
      pluginAudio.current = URL.createObjectURL(stream);
      element.src = pluginAudio.current;
    } else {
      element.src = stream;
    }
  };

  const [session] = useState(playbackSession);
  const resolveTrackStream = async (providerClient, id, targetSong, valid, background = false, refresh = false, stream = false) => {
    const deps = playbackDepsRef.current;
    const qualityLevel = deps.qualityRef?.current;
    const qqQualityLevel = deps.qqQualityRef?.current;
    const resolve = async () =>
      id === 'netease'
        ? await providerClient.resolvePlayback(
            targetSong.id,
            capabilities[id].playbackQuality && qualityLevel && qualityLevel !== 'standard'
              ? { level: qualityLevel }
              : undefined
          )
        : id === 'local'
          ? await providerClient.resolvePlayback(targetSong.id)
          : await providerClient.resolvePlayback(
              targetSong.id,
              targetSong.mediaMid,
              capabilities[id].playbackQuality && qqQualityLevel && qqQualityLevel !== 'standard'
                ? { level: qqQualityLevel }
                : undefined
            );
    const level = id === 'netease' ? qualityLevel : qqQualityLevel;
    const online = id === 'netease' || id === 'qqmusic';
    const cacheKey = online && JSON.stringify([id, identity.current[id].current(), targetSong.accountId,
      targetSong.id, targetSong.mediaMid, level]);
    const url = online
      ? await session.get(cacheKey,
        () => resolveOnline(id, targetSong, level, resolve, { valid, background, stream }), valid, { refresh, provider: id, background })
      : await resolve();
    let streamUrl = '';
    let info = null;
    if (id === 'local') {
      streamUrl = url?.url || '';
      if (!streamUrl) throw Error('未获取到本地音频地址');
      if (url?.contentType?.startsWith('audio/ogg;') && audio.current?.canPlayType(url.contentType) === '') {
        throw Error('当前系统不支持这首 Ogg 音频的编码');
      }
    } else {
      info = url?.data?.[0];
      if (!info?.url || (info.code != null && info.code !== 200) || (url.code != null && url.code !== 200)) {
        throw Error('未获取到播放资源，请稍后重试');
      }
      streamUrl = info.url;
    }
    const trialBanner = info?.freeTrialInfo ? '当前为试听片段' : '';
    const trial = info?.freeTrialInfo;
    const isTrial = !!(trial && Number(trial.end) > Number(trial.start));
    const nextTrackQuality =
      (id === 'netease' || id === 'qqmusic') && (info?.level || info?.br || isTrial)
        ? {
            level: typeof info.level === 'string' ? info.level : null,
            br: Number.isFinite(Number(info.br)) && Number(info.br) > 0 ? Number(info.br) : null,
            isTrial,
          }
        : null;
    return {
      streamUrl, trialBanner, nextTrackQuality, cacheKey, lx: url?.lx, start: url?.start,
      permit: id === 'netease' && !trialBanner ? info?.listeningPermit : null,
    };
  };

  const prefetchNext = useRef(null);
  useEffect(() => {
    prefetchNext.current = async (current, live) => {
      const queue = () => mixedQueueRef.current || workRef.current[current.provider]?.queue;
      const ready = () => live() && playingRef.current && songRef.current === current &&
        !pendingPlay.current && !recoveringRef.current && !bufferingRef.current;
      if (!ready()) return;
      const snapshot = queue();
      if (!sameTrack(snapshot?.tracks[snapshot.index], current)) return;
      await session.prefetch(snapshot, async track => {
        const id = track.provider;
        const w = workRef.current[id];
        const accountId = w.profile?.userId || null;
        if (w.identityUnknown || w.accountBusy || !capabilities[id]?.resolvePlayback ||
            (id === 'qqmusic' && !accountId) ||
            (snapshot.type !== 'custom' && track.accountId !== accountId)) return;
        const generation = identity.current[id].current();
        const valid = () => ready() && queue() === snapshot && identity.current[id].isCurrent(generation);
        const provider = await getProvider(id);
        if (valid()) await resolveTrackStream(provider, id, { ...track, accountId }, valid, true);
      });
    };
  });
  useEffect(() => {
    if (!playing || buffering || !song) return;
    let live = true;
    const timer = setTimeout(() => void prefetchNext.current(song, () => live), 2500);
    return () => { live = false; clearTimeout(timer); };
  }, [playing, buffering, song]);

  const cancelPlaylistFill = (provider, playlistId) => {
    const fill = fillingPlaylist.current;
    if (!fill || (provider && fill.provider !== provider)) return;
    if (playlistId != null && String(fill.playlistId) === String(playlistId)) return;
    playlistFill.current.next();
    fillingPlaylist.current = null;
  };

  const changePlaybackRate = rate => {
    setPlaybackRate(rate);
    if (audio.current) audio.current.playbackRate = rate;
  };

  useEffect(() => {
    if (!showQueue) {
      clearFocus.current = false;
      return;
    }
    if (!confirmClear) {
      if (clearFocus.current) {
        clearFocus.current = false;
        (
          document.querySelector('.lw-clear-queue') || document.querySelector('.queue-header button')
        )?.focus();
      }
      return;
    }
    clearFocus.current = true;
    const box = document.querySelector('.lw-confirm');
    const items = () => Array.from(box?.querySelectorAll('button:not([disabled])') || []);
    box?.querySelector('[data-cancel]')?.focus();
    const trap = e => {
      if (e.key !== 'Tab') return;
      const list = items();
      if (!list.length) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const first = items()[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
      e.stopPropagation();
    };
    box?.addEventListener('keydown', trap);
    return () => box?.removeEventListener('keydown', trap);
  }, [confirmClear, showQueue]);

  const isPlayInterruptedError = e =>
    e?.name === 'AbortError' ||
    /interrupted by a call to pause|interrupted by a new load request/i.test(String(e?.message || ''));

  const syncLyric = position => {
    const index = lyricIndexAt(lyricsRef.current, position);
    if (index !== lyricIndexRef.current) {
      lyricIndexRef.current = index;
      lyricIndexStore.setIndex(index);
    }
  };

  const replaceLyrics = (items, explicitPosition = null) => {
    lyricsRef.current = items;
    setLyrics(items);
    if (!items.length) {
      lyricIndexRef.current = -1;
      lyricIndexStore.setIndex(-1);
      return;
    }
    const targetPos =
      explicitPosition != null
        ? explicitPosition
        : audio.current && audio.current.readyState >= 1
          ? audio.current.currentTime || 0
          : 0;
    syncLyric(targetPos);
  };

  const queuePlaybackSave = (id, user, state) => {
    if (!state) {
      saved.current.retryProviders.delete(id);
      return;
    }
    const generation = identity.current[id].current();
    const markCurrent = songRef.current?.provider === id;
    const stillCurrent = () =>
      identity.current[id].isCurrent(generation) &&
      String(workRef.current[id].profile?.userId) === String(user);
    saved.current.chain = saved.current.chain
      .catch(() => {})
      .then(async () => {
        if (!stillCurrent()) return;
        await invoke('playback_state_save', { state, markCurrent });
        if (stillCurrent()) saved.current.retryProviders.delete(id);
      })
      .catch(() => {
        if (stillCurrent()) {
          saved.current.retryProviders.add(id);
          update(id, { storageStatus: '播放状态保存失败' });
        }
      });
  };

  const saveQq = () => {
    const user = workRef.current.qqmusic.profile?.userId;
    if (!user || workRef.current.qqmusic.identityUnknown) {
      saved.current.retryProviders.delete('qqmusic');
      return;
    }
    if (fm.current.qqmusic.suspended) return;
    const current = songRef.current;
    const q = workRef.current.qqmusic.queue;
    if (current?.provider === 'qqmusic' && q) {
      providerSettings.current.qqmusic = { ...settings.current };
      if (q.type !== 'fm' || fm.current.qqmusic.accountId === q.accountId) {
        qqSaved.current.cleared = false;
        if (q.type === 'fm') qqSaved.current.fm = q;
        else qqSaved.current.queue = q;
        const kind = q.type === 'fm' ? 'fm' : 'normal';
        const resume = qqSaved.current.resume;
        qqSaved.current.currentKind = kind === 'fm' ? 'fm' : null;
        qqSaved.current.position = resume?.kind === kind ? resume.position : (audio.current?.currentTime ?? 0);
      }
    }
    if (!qqSaved.current.queue && !qqSaved.current.fm && !qqSaved.current.cleared) {
      saved.current.retryProviders.delete('qqmusic');
      return;
    }
    let state;
    try {
      state = makeQqPlaybackState({
        accountId: user,
        queue: qqSaved.current.queue,
        fmQueue: qqSaved.current.fm,
        currentKind: qqSaved.current.currentKind,
        position: qqSaved.current.position,
        ...(providerSettings.current.qqmusic || settings.current),
      });
    } catch {
      saved.current.retryProviders.delete('qqmusic');
      update('qqmusic', { storageStatus: '播放状态无法保存' });
      return;
    }
    queuePlaybackSave('qqmusic', user, state);
  };

  const saveLocalQueue = () => {
    if (
      !canLocalLibrary ||
      !capabilities?.local?.persistQueue ||
      !playbackDepsRef.current.localInitRef?.current?.ready
    )
      return;
    const q = workRef.current.local.queue;
    let payload = null;
    if (q && Array.isArray(q.tracks) && q.tracks.length > 0) {
      const a = audio.current;
      const rawPos =
        songRef.current?.provider === 'local'
          ? (localSaved.current.resume?.position ?? a?.currentTime ?? 0)
          : localSaved.current.position;
      const position = Number.isFinite(rawPos)
        ? Math.min(86400, Math.max(0, Math.round(rawPos * 100) / 100))
        : 0;
      localSaved.current.position = position;
      localSaved.current.cleared = false;
      payload = localQueueSnapshot(q.tracks, q.index, position);
    } else if (localSaved.current.cleared) {
      payload = { ids: [], index: null, position: 0 };
    }
    if (!payload) return;
    localSaved.current.writer ??= createLocalQueueWriter(
      data => local.setQueue(data),
      storageStatus => {
        if (storageStatus) saved.current.retryProviders.add('local');
        else saved.current.retryProviders.delete('local');
        update('local', { storageStatus });
      },
    );
    const localWrite = Promise.resolve(localSaved.current.writer(payload)).catch(() => {});
    saved.current.chain = Promise.all([saved.current.chain.catch(() => {}), localWrite]).then(() => {});
  };

  const saveNow = (progressProvider = null) => {
    if (mixedQueueRef.current) return;
    const shouldSave = id =>
      !progressProvider || id === progressProvider || saved.current.retryProviders.has(id);
    if (shouldSave('qqmusic')) saveQq();
    if (shouldSave('local')) saveLocalQueue();
    if (!shouldSave('netease')) return;
    const user = workRef.current.netease.profile?.userId;
    if (!user || workRef.current.netease.identityUnknown) {
      saved.current.retryProviders.delete('netease');
      return;
    }
    const a = audio.current;
    const current = songRef.current;
    const q = workRef.current.netease.queue;
    if (current?.provider === 'netease' && q) {
      providerSettings.current.netease = { ...settings.current };
      saved.current.current = {
        provider: 'netease',
        kind: q.type === 'fm' ? 'fm' : 'normal',
        index: q.index,
        position: saved.current.resume?.position ?? a?.currentTime ?? 0,
      };
      if (q.type === 'fm') saved.current.fm = { ...q, tracks: [...fm.current.netease.tracks] };
      else saved.current.normal = q;
    }
    let state;
    try {
      state = makePlaybackState({
        accountId: user,
        normalQueue: saved.current.normal,
        fmQueue: saved.current.fm,
        current: saved.current.current,
        ...(providerSettings.current.netease || settings.current),
      });
    } catch {
      saved.current.retryProviders.delete('netease');
      update('netease', { storageStatus: '播放状态无法保存' });
      return;
    }
    queuePlaybackSave('netease', user, state);
  };

  const scheduleSave = (immediate = false, progressProvider = null) => {
    const pending = saved.current;
    if (immediate) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.timer = null;
      saveNow();
      return;
    }
    if (pending.timer) {
      // 合并到已有定时器的队列或设置更新仍需要全量保存。
      if (pending.progressProvider !== progressProvider) pending.progressProvider = null;
      return;
    }
    pending.progressProvider = progressProvider;
    pending.timer = setTimeout(() => {
      pending.timer = null;
      const provider = pending.progressProvider;
      saveNow(provider === songRef.current?.provider ? provider : null);
    }, 3000);
  };

  const completePlaylist = async (fill, provider) => {
    const { origin, playlistId, startPage, accountId, generation, token, provider: id } = fill;
    const ownedQueue = () => {
      if (!playlistFill.current.isCurrent(token) || !identity.current[id].isCurrent(generation))
        return null;
      const workspace = workRef.current[id];
      const queue = workspace.queue;
      const current = songRef.current;
      return !workspace.identityUnknown &&
        (workspace.profile?.userId || null) === accountId &&
        !mixedQueueRef.current &&
        queue?.[queueOrigin] === origin &&
        current?.provider === id &&
        queue.tracks[queue.index]?.id === current.id
        ? queue
        : null;
    };
    const seen = new Set(origin.songs.map(track => String(track.id)));
    const maxPage = id === 'qqmusic' ? 100 : 10000;
    try {
      for (let page = 1; page <= maxPage; page++) {
        const before = ownedQueue();
        if (!before || before.tracks.length >= MAX_AUTO_PLAYLIST_TRACKS) break;
        if (page === startPage) {
          if (fill.lastPage) break;
          continue;
        }
        const result = await provider.getPlaylistTracks(playlistId, { page });
        const queue = ownedQueue();
        if (!queue || !Array.isArray(result?.songs) || !result.songs.length) break;
        for (const track of queue.tracks) seen.add(String(track.id));
        const tracks = [...queue.tracks];
        for (const track of result.songs) {
          if (tracks.length >= MAX_AUTO_PLAYLIST_TRACKS) break;
          const key = String(track.id);
          if (seen.has(key)) continue;
          seen.add(key);
          tracks.push({ ...track, provider: id, accountId });
        }
        if (tracks.length > queue.tracks.length) {
          const next = { ...queue, tracks };
          const state = id === 'qqmusic'
            ? makeQqPlaybackState({ accountId, queue: next, ...settings.current })
            : makePlaybackState({
                accountId, normalQueue: next, fmQueue: saved.current.fm, ...settings.current,
              });
          // Leave room for current-position fields and native JSON serialization.
          if (new TextEncoder().encode(JSON.stringify(state)).length > MAX_AUTO_PLAYLIST_SNAPSHOT_BYTES)
            break;
          const prior = rollbackRef.current;
          if (prior?.stagedQueues[id] === queue) {
            prior.stagedQueues[id] = next;
            const previous = prior.queuesBefore[id];
            if (previous?.[queueOrigin] === origin) prior.queuesBefore[id] = { ...previous, tracks };
          }
          update(id, { queue: next });
          scheduleSave();
        }
        if (id === 'qqmusic' ? result.hasMore === false : result.hasMore !== true && !(result.total > page * 100))
          break;
      }
    } catch {
      // Keep the queue gathered so far when the catalog is unavailable.
    } finally {
      if (fillingPlaylist.current === fill) fillingPlaylist.current = null;
    }
  };

  // 歌词加载：play() 与恢复流程共用；同时合并译文与罗马音
  const loadLyricsFor = (s, isCurrent, onFail, provider, position, prefetched) => {
    if (!s || !capabilities[s.provider]?.getLyrics) return;
    const sameSong = () =>
      songRef.current === s ||
      (!!songRef.current &&
        songRef.current.id === s.id &&
        songRef.current.provider === s.provider &&
        String(songRef.current.accountId ?? '') === String(s.accountId ?? ''));
    const settle = fn => {
      if (!isCurrent() || !sameSong()) return;
      fn();
    };
    const request =
      prefetched ||
      Promise.resolve(provider || getProvider(s.provider))
        .then(p => p.getLyrics(s.id))
        .then(
          data => ({ data }),
          () => ({ failed: true })
        );
    request.then(result =>
      settle(() => {
        if (result.failed) {
          if (onFail) onFail();
          else setLyricStatus('error');
          return;
        }
        const data = result.data;
        const parsed = parseSongLyrics(data);
        replaceLyrics(parsed, position);
        setLyricStatus(parsed.length ? 'ready' : data?.nolyric ? 'instrumental' : 'empty');
      })
    );
  };

  const restoreSaved = async (user, generation, playToken) => {
    try {
      const result = await invoke('playback_state_load');
      if (
        !identity.current.netease.isCurrent(generation) ||
        String(workRef.current.netease.profile?.userId) !== String(user) ||
        !playback.current.isCurrent(playToken)
      )
        return;
      if (result.status === 'empty') return;
      if (result.status !== 'ok') {
        update('netease', { storageStatus: '播放状态无法恢复' });
        return;
      }
      const state = restorePlaybackState(result.state, user);
      if (!state) return;
      providerSettings.current.netease = {
        mode: state.mode,
        volume: state.volume,
        muted: state.muted,
      };
      saved.current.normal = state.normalQueue
        ? { ...state.normalQueue, provider: 'netease', accountId: user }
        : null;
      if (fm.current.netease.accountId !== user && state.fmQueue) {
        saved.current.fm = { ...state.fmQueue, type: 'fm', provider: 'netease', accountId: user };
        fm.current.netease = makeFmState(fm.current.netease.generation + 1, user, state.fmQueue.tracks);
      }
      if (songRef.current || pendingPlay.current) {
        saved.current.current = state.current ? { provider: 'netease', ...state.current } : null;
        const queue = state.current?.kind === 'fm' ? saved.current.fm : saved.current.normal;
        if (queue) update('netease', { queue });
        return;
      }
      settings.current = { mode: state.mode, volume: state.volume, muted: state.muted };
      setMode(state.mode);
      setVolume(state.volume);
      setMuted(state.muted);
      audio.current.volume = state.volume;
      audio.current.muted = state.muted;
      const c = state.current;
      const q = c?.kind === 'fm' ? saved.current.fm : saved.current.normal;
      if (!c || !q) return;
      const track = q.tracks[c.index];
      if (!track) return;
      const snapshot = { ...q, index: c.index };
      saved.current.current = {
        provider: 'netease',
        kind: c.kind,
        index: c.index,
        position: c.position,
      };
      saved.current.resume = { provider: 'netease', id: track.id, position: c.position };
      songRef.current = track;
      setSong(track);
      if (track.provider === 'netease') {
        resumedLyric.current = track;
        loadLyricsFor(
          track,
          () =>
            identity.current.netease.isCurrent(generation) &&
            playback.current.isCurrent(playToken) &&
            String(workRef.current.netease.profile?.userId) === String(user),
          () => setLyricStatus('idle'),
          undefined,
          state.current?.position
        );
      }
      setRestoredProgress({ position: c.position, duration: (track.duration || 0) / 1000 });
      update('netease', { queue: snapshot });
    } catch {
      if (identity.current.netease.isCurrent(generation)) {
        update('netease', { storageStatus: '播放状态读取失败' });
      }
    }
  };

  const restoreQq = async (user, generation) => {
    const playToken = playback.current.current();
    try {
      const result = await invoke('playback_state_load', { provider: 'qqmusic' });
      if (
        !identity.current.qqmusic.isCurrent(generation) ||
        !playback.current.isCurrent(playToken) ||
        String(workRef.current.qqmusic.profile?.userId) !== String(user)
      )
        return;
      if (result.status === 'empty') return;
      if (result.status !== 'ok') {
        update('qqmusic', { storageStatus: '播放状态无法恢复' });
        return;
      }
      const state = restoreQqPlaybackState(result.state, user);
      if (
        !state ||
        songRef.current?.provider === 'qqmusic' ||
        pendingPlay.current?.provider === 'qqmusic'
      )
        return;
      providerSettings.current.qqmusic = {
        mode: state.mode,
        volume: state.volume,
        muted: state.muted,
      };
      qqSaved.current.queue = state.queue;
      if (fm.current.qqmusic.accountId !== user && state.fmQueue) {
        qqSaved.current.fm = state.fmQueue;
        fm.current.qqmusic = makeFmState(fm.current.qqmusic.generation + 1, user, state.fmQueue.tracks);
      }
      qqSaved.current.currentKind = state.currentKind;
      qqSaved.current.position = state.position;
      const queue = state.currentKind === 'fm' ? qqSaved.current.fm : state.queue;
      if (!queue) return;
      update('qqmusic', { queue });
      if (songRef.current || pendingPlay.current) return;
      const track = queue.tracks[queue.index];
      if (!track) return;
      settings.current = { mode: state.mode, volume: state.volume, muted: state.muted };
      setMode(state.mode);
      setVolume(state.volume);
      setMuted(state.muted);
      audio.current.volume = state.volume;
      audio.current.muted = state.muted;
      qqSaved.current.resume = { id: track.id, position: state.position, kind: state.currentKind ?? 'normal' };
      songRef.current = track;
      setSong(track);
      setRestoredProgress({ position: state.position, duration: (track.duration || 0) / 1000 });
      update('qqmusic', { queue });
    } catch {
      if (identity.current.qqmusic.isCurrent(generation)) {
        update('qqmusic', { storageStatus: '播放状态读取失败' });
      }
    }
  };

  const changeStop = plan => {
    stopRef.current = plan;
    setStopPlan(plan);
  };

  const stopAfter = (queue, index) => {
    if (!queue) {
      changeStop(null);
      setSkipNotice('');
      return;
    }
    const current = songRef.current;
    const live = mixedQueueRef.current || workRef.current[current?.provider]?.queue;
    if (live !== queue || !sameTrack(queue.tracks[queue.index], current) ||
        !queue.tracks[index] || pendingPlay.current || queue.type === 'interlude' ||
        queue.type === 'fm' || queue.source === 'fm') return;
    if (isStop(stopRef.current, queue.tracks[index])) {
      stopAfter(null);
      return;
    }
    const marked = markStop(queue, index);
    playbackDepsRef.current.selectSleepMode('off');
    changeStop(marked.plan);
    setSkipNotice('');
    if (mixedQueueRef.current) {
      mixedQueueRef.current = marked.queue;
      setMixedQueue(marked.queue);
    } else update(current.provider, { queue: marked.queue });
  };

  // A removed endpoint must not silently turn back into infinite shuffle/repeat.
  const reconcileStop = (queue, reason, stopped = false) => {
    const plan = stopRef.current;
    if (!plan || (!stopped && queue?.tracks.some(track => isStop(plan, track)))) return;
    changeStop(null);
    if (!stopped) playbackDepsRef.current.selectSleepMode('track');
    setSkipNotice(stopped ? '已取消收台' : reason + '，改为播完本首收台');
  };

  const pauseForSleep = () => {
    stopLx();
    playWantedRef.current = false;
    if (pendingPlay.current) pendingPlay.current.autoplay = false;
    if (recoveringRef.current) {
      nextPlayback();
      cancelRecovery();
    }
    if (!audio.current.paused) audio.current.pause();
    setPlaying(false);
    setBuffering(false);
  };

  const clearProviderSavedState = id => {
    const mixed = mixedQueueRef.current;
    const switching = pendingPlay.current?.interludeProviders;
    if (switching?.includes(id)) {
      nextPlayback();
      pendingPlay.current = null;
      rollbackRef.current = null;
      clearPlayTimeout();
    }
    const previous = rollbackRef.current?.previousMixedQueue;
    if (previous?.returnTo?.song.provider === id) {
      rollbackRef.current.previousMixedQueue = { ...previous, returnTo: null };
    }
    if (mixed?.type === 'interlude' &&
        (mixed.returnTo?.song.provider === id || songRef.current?.provider === id)) {
      const next = songRef.current?.provider === id ? null : { ...mixed, returnTo: null };
      mixedQueueRef.current = next;
      setMixedQueue(next);
      setSkipNotice('账号已变化，已取消插播返回');
    }
    if (songRef.current?.provider === id) reconcileStop(null, '', true);
    else if (stopRef.current?.provider === id) reconcileStop(null, '收台账号已变化');
    saved.current.retryProviders.delete(id);
    if (queueAdvance.current?.providers.has(id)) cancelQueueAdvance();
    if (
      pendingPlay.current?.provider === id ||
      (rollbackRef.current &&
        (rollbackRef.current.song.provider === id || rollbackRef.current.targetProvider === id))
    ) {
      rollbackRef.current = null;
    }
    if (id === 'qqmusic') {
      providerSettings.current.qqmusic = null;
      qqSaved.current.queue = null;
      qqSaved.current.fm = null;
      qqSaved.current.currentKind = null;
      qqSaved.current.position = 0;
      qqSaved.current.resume = null;
      qqSaved.current.cleared = false;
    }
    if (id === 'netease') {
      resumedLyric.current = null;
      providerSettings.current.netease = null;
      if (saved.current.timer) clearTimeout(saved.current.timer);
      saved.current.timer = null;
      saved.current.normal = null;
      saved.current.fm = null;
      saved.current.current = null;
      saved.current.resume = null;
    }
    if (songRef.current?.provider === id) {
      listening.current.clear();
    }
  };

  const stopProviderPlayback = id => {
    cancelPlaylistFill(id);
    if (id.startsWith('plugin:') && songRef.current?.provider === id && pluginAudio.current) {
      URL.revokeObjectURL(pluginAudio.current);
      pluginAudio.current = null;
    }
    if (pendingPlay.current?.provider === id) {
      nextPlayback();
      pendingPlay.current = null;
    }
    if (recoveringRef.current && songRef.current?.provider === id) {
      nextPlayback();
      cancelRecovery();
    }
    if (songRef.current?.provider === id) {
      nextPlayback();
      playWantedRef.current = false;
      resetPlaybackWatch('', 0);
      audio.current.pause();
      audio.current.removeAttribute('src');
      audio.current.load();
      songRef.current = null;
      setSong(null);
      setTrackQuality(null);
      replaceLyrics([]);
      setRestoredProgress(null);
    }
  };

  const cancelQueueAdvance = () => {
    queueAdvance.current = null;
    for (const state of Object.values(fm.current)) state.waitingFor = null;
    setSkipNotice('');
  };

  const play = async (s, queueSnapshot, {
    autoOpenStage = false, shuffleState, advance, refresh = false, startAt, autoplay = true, returning = false,
  } = {}) => {
    if (!advance) cancelQueueAdvance();
    const deps = playbackDepsRef.current;
    deps.stopSmoothFade?.({ restoreVolume: false });
    const id = s.provider;
    const w = workRef.current[id];
    const inserting = queueSnapshot?.type === 'interlude';
    const isMixed = queueSnapshot?.type === 'custom' || inserting;
    let targetSong = s;
    if (isMixed) {
      if (id === 'local') {
        if (!canLocalLibrary) {
          deps.setCustomPlaylistNotice?.('当前环境不支持本地曲库播放');
          return;
        }
        targetSong = { ...s, accountId: 'local' };
      } else if (id === 'netease') {
        if (w.identityUnknown) {
          deps.setCustomPlaylistNotice?.('网易云账号正在验证中，请稍后再试');
          return;
        }
        targetSong = { ...s, accountId: w.profile?.userId || null };
      } else if (id === 'qqmusic') {
        if (w.identityUnknown || (platformFlavor.qqmusic !== 'mock' && !w.profile?.userId)) {
          deps.setCustomPlaylistNotice?.('此歌曲来自 QQ 音乐，请先登录 QQ 音乐后播放');
          return;
        }
        targetSong = { ...s, accountId: w.profile?.userId || null };
      }
    } else if (w.identityUnknown || s.accountId !== (w.profile?.userId || null)) {
      update(id, { message: '账号已变化，请重新浏览歌曲' });
      return;
    }
    if (!capabilities[id]?.resolvePlayback) {
      const msg =
        id === 'qqmusic' && platformFlavor.qqmusic === 'mock'
          ? 'QQ 音乐模拟模式不支持播放'
          : 'QQ 音乐播放暂不可用';
      if (isMixed) deps.setCustomPlaylistNotice?.(msg);
      else update(id, { message: msg });
      return;
    }
    clearPendingSeek();
    clearPlayTimeout();
    streamBrokenRef.current = false;
    cancelRecovery();
    const current = songRef.current;
    const activeQueue = mixedQueueRef.current || (current && workRef.current[current.provider].queue);
    const sameBrowsePage =
      !queueSnapshot &&
      activeQueue?.provider === id &&
      activeQueue[queueOrigin]?.songs === w.songs;
    const browseIndex = sameBrowsePage
      ? activeQueue.tracks.findIndex(track => track.id === targetSong.id)
      : -1;
    const fromBrowse = !queueSnapshot && browseIndex < 0;
    const playlistId = fromBrowse && w.trackOrigin === 'playlist' && id !== 'local'
      ? w.qqPlaylist?.id
      : null;
    let snapshot =
      queueSnapshot || (browseIndex >= 0 ? { ...activeQueue, index: browseIndex } : {
        source: w.trackOrigin || 'unknown',
        ...(id === 'netease' && playlistId != null ? { sourceId: playlistId } : {}),
        tracks: [...w.songs],
        index: w.songs.findIndex(
          item =>
            item.id === targetSong.id &&
            item.provider === targetSong.provider &&
            item.accountId === targetSong.accountId
        ),
        provider: id,
        accountId: targetSong.accountId,
        [queueOrigin]: { songs: w.songs },
      });
    const origin = snapshot[queueOrigin];
    const sameQueue = activeQueue && (
      (origin && activeQueue[queueOrigin] === origin) ||
      activeQueue.tracks === snapshot.tracks ||
      (isMixed && activeQueue.type === 'custom' && activeQueue.playlistId === snapshot.playlistId)
    );
    if (!sameQueue) cancelPlaylistFill();
    if (
      playlistId != null &&
      snapshot.index >= 0 &&
      (id === 'qqmusic'
        ? w.qqHasMore !== false || w.qqTrackPage > 1
        : w.playlistMeta?.hasMore || w.playlistMeta?.total > w.songs.length || w.qqTrackPage > 1)
    ) {
      fillingPlaylist.current = {
        origin,
        playlistId,
        startPage: w.qqTrackPage || 1,
        lastPage: w.qqHasMore === false && (id === 'qqmusic' || w.qqTrackPage > 1),
        accountId: targetSong.accountId,
        generation: identity.current[id].current(),
        token: playlistFill.current.next(),
        provider: id,
      };
    }
    const fill = fillingPlaylist.current;
    const waitingFill = fill?.origin === origin && !fill?.started ? fill : null;
    for (const state of Object.values(fm.current)) {
      state.autoStart = false;
      state.waitingFor = null;
    }
    deps.setFmStageProvider?.(provider => snapshot.type === 'fm' && provider === id ? provider : null);
    const token = nextPlayback();
    const generation = identity.current[id].current();
    const request = { provider: id, generation, autoplay };
    if (inserting || returning) request.interludeProviders = [current?.provider || id, id];
    pendingPlay.current = request;
    const valid = () => playback.current.isCurrent(token) && identity.current[id].isCurrent(generation);
    let prior = rollbackRef.current;
    let trialBanner = '';
    let resolving = true;
    let resolvedKey;
    if (isMixed) deps.setCustomPlaylistNotice?.(`正在准备播放「${targetSong.name}」…`);
    else update(id, { message: '正在获取歌曲…' });
    try {
      const p = await getProvider(id);
      if (!valid()) return;
      const skipResumedLyric =
        !!resumedLyric.current &&
        resumedLyric.current.id === targetSong.id &&
        resumedLyric.current.provider === targetSong.provider &&
        String(resumedLyric.current.accountId ?? '') === String(targetSong.accountId ?? '') &&
        lyricStatus === 'ready';
      resumedLyric.current = null;
      const lyricRequest = skipResumedLyric
        ? null
        : Promise.resolve()
            .then(() => p.getLyrics(targetSong.id))
            .then(
              data => ({ data }),
              () => ({ failed: true })
            );
      if (isNeteaseCatalogListen(targetSong, snapshot.source)) {
        const pendingRestore = prepareNeteaseFirstStream?.(targetSong.accountId);
        if (pendingRestore) {
          await pendingRestore;
          if (!valid()) return;
        }
      }
      const { streamUrl, lx, start, trialBanner: resolvedBanner, nextTrackQuality, permit, cacheKey } = await resolveTrackStream(
        p,
        id,
        targetSong,
        valid, false, refresh, request.autoplay
      );
      if (!valid()) return;
      if (request.interludeProviders?.some(key => workRef.current[key].accountBusy)) {
        throw Error('账号正在切换，请稍后再试');
      }
      if (Number.isFinite(startAt) && resolvedBanner) {
        throw Error('当前歌曲仅支持试听，无法从指定位置播放');
      }
      resolvedKey = cacheKey;
      resolving = false;
      trialBanner = resolvedBanner;
      const previousSong = songRef.current;
      if (previousSong && !prior) {
        prior = {
          song: previousSong,
          identity: identity.current[previousSong.provider].current(),
          source: audio.current.getAttribute('src'),
          position: audio.current.currentTime,
          wasPlaying: !audio.current.paused,
          previousQueue: workRef.current[previousSong.provider].queue,
          previousMixedQueue: mixedQueueRef.current,
          targetProvider: id,
          targetQueue: workRef.current[id].queue,
          queuesBefore: {
            netease: workRef.current.netease.queue,
            qqmusic: workRef.current.qqmusic.queue,
            local: workRef.current.local.queue,
          },
          stagedQueues: {},
          settings: { ...settings.current },
          normal: saved.current.normal,
          fm: saved.current.fm,
          current: saved.current.current,
          resume: saved.current.resume,
          qqQueue: qqSaved.current.queue,
          qqCurrentKind: qqSaved.current.currentKind,
          qqIdentity: identity.current.qqmusic.current(),
          qqPosition: qqSaved.current.position,
          qqResume: qqSaved.current.resume,
          qqCleared: qqSaved.current.cleared,
          localResume: localSaved.current.resume,
          localPosition: localSaved.current.position,
          localCleared: localSaved.current.cleared,
          lyrics: [...lyricsRef.current],
          lyricStatus,
          restoredProgress,
          trackQuality,
        };
      }
      if (inserting && !snapshot.returnTo) {
        const queue = prior?.previousMixedQueue || prior?.previousQueue;
        if (!prior || !sameTrack(queue?.tracks[queue.index], prior.song) ||
            queue.type === 'interlude' || queue.type === 'fm') return;
        snapshot = { ...snapshot, returnTo: interludeContext(prior, queue) };
      }
      if (prior) rollbackRef.current = prior;
      if (audio.current && !audio.current.paused && audio.current.readyState >= 3) {
        sampleListening(audio.current);
      }
      if (!isMixed || (songRef.current && !mixedQueueRef.current)) saveNow();
      listening.current.settle();
      listening.current.start({
        provider: targetSong.provider,
        accountId: targetSong.accountId,
        trackId: targetSong.id,
        source: snapshot.source || 'unknown',
        sourceId: snapshot.source === 'playlist' ? snapshot.sourceId : null,
        permit,
        reportable: isNeteaseCatalogListen(targetSong, snapshot.source, Boolean(trialBanner)),
      });
      const qqResume = qqSaved.current.resume;
      const resume = Number.isFinite(startAt) ? Math.max(0, startAt) : isMixed
        ? 0
        : id === 'qqmusic' && qqResume?.id === targetSong.id &&
            qqResume.kind === (snapshot.type === 'fm' ? 'fm' : 'normal')
          ? qqResume.position
          : id === 'local' && localSaved.current.resume?.id === targetSong.id
            ? localSaved.current.resume.position
            : saved.current.resume?.provider === id && saved.current.resume?.id === targetSong.id
              ? saved.current.resume.position
              : 0;
      if (!isMixed) {
        saved.current.resume = null;
        qqSaved.current.resume = null;
        localSaved.current.resume = null;
      }
      const changeSource = songRef.current?.provider !== id;
      playWantedRef.current = request.autoplay;
      resetPlaybackWatch(`${id}:${targetSong.id}`, resume);
      songRef.current = targetSong;
      if (changeSource && !isMixed && !returning) {
        const target = providerSettings.current[id];
        if (target) {
          settings.current = { ...target };
          setMode(target.mode);
          setVolume(target.volume);
          setMuted(target.muted);
          audio.current.volume = target.volume;
          audio.current.muted = target.muted;
        } else {
          providerSettings.current[id] = { ...settings.current };
        }
      }
      setSong(targetSong);
      setTrackQuality(nextTrackQuality);
      if (!skipResumedLyric) {
        replaceLyrics([]);
        setLyricStatus('loading');
        loadLyricsFor(targetSong, valid, undefined, p, undefined, lyricRequest);
      }
      setRestoredProgress(null);
      const liveQueue = isMixed ? mixedQueueRef.current : workRef.current[id].queue;
      if (snapshot.type === 'fm' && fm.current[id]?.accountId === targetSong.accountId) {
        const tracks = fm.current[id].tracks;
        const index = tracks.findIndex(track => track.id === targetSong.id);
        if (index >= 0) snapshot = { ...snapshot, tracks: [...tracks], index };
      }
      if (origin && liveQueue?.[queueOrigin] === origin) {
        // A background page can arrive while the stream URL is resolving.
        snapshot = { ...snapshot, tracks: liveQueue.tracks };
      }
      if (!returning && !inserting && queueMode(settings.current.mode, snapshot) === 'shuffle') {
        const fromIndex = current
          ? snapshot.tracks.findIndex(track => track.provider === current.provider && track.id === current.id)
          : -1;
        snapshot = {
          ...snapshot,
          [queueShuffle]: shuffleState || recordShuffleTrack(
            snapshot.tracks, fromIndex, snapshot.index, sameQueue ? activeQueue[queueShuffle] : undefined
          ),
        };
      } else if (!returning && snapshot[queueShuffle]) {
        snapshot = { ...snapshot, [queueShuffle]: undefined };
      }
      if (isMixed) {
        const nextMixed = {
          ...snapshot,
          tracks: snapshot.tracks.map((item, idx) =>
            idx === snapshot.index ? retainStop(item, targetSong) : item),
        };
        mixedQueueRef.current = nextMixed;
        setMixedQueue(nextMixed);
      } else {
        mixedQueueRef.current = null;
        setMixedQueue(null);
        update(id, { queue: snapshot });
        if (prior) prior.stagedQueues[id] = snapshot;
        if (id === 'netease') {
          if (snapshot.type === 'fm') saved.current.fm = snapshot;
          else saved.current.normal = snapshot;
          saved.current.current = {
            provider: 'netease',
            kind: snapshot.type === 'fm' ? 'fm' : 'normal',
            index: snapshot.index,
            position: resume,
          };
        } else if (id === 'local') {
          localSaved.current.position = resume;
          localSaved.current.cleared = false;
        }
      }
      if (resume > 0) {
        const target = audio.current;
        target.addEventListener(
          'loadedmetadata',
          () => {
            if (valid() && songRef.current === targetSong) {
              try {
                target.currentTime = Number.isFinite(startAt) && resume < target.duration
                  ? resume
                  : clampResumePosition(resume, target.duration);
              } catch {
                update(id, { message: '无法恢复播放进度' });
              }
            }
          },
          { once: true }
        );
      }
      if (lx) {
        lxRef.current = lx;
        if (!request.autoplay) {
          stopLx();
          audio.current.removeAttribute('src');
          audio.current.load();
        }
      } else attachStream(audio.current, streamUrl);
      // For a paused return the first save can precede loadedmetadata. Seed the
      // media element's default start position as well as the guarded seek above.
      if (Number.isFinite(startAt) && resume > 0 && audio.current.readyState === 0) {
        try { audio.current.currentTime = resume; } catch { /* metadata will retry */ }
      }
      syncLyric(resume);
      if (playbackRate !== 1) audio.current.playbackRate = playbackRate;
      if (request.autoplay) {
        deps.triggerSmoothFade?.(settings.current.volume);
        if (lx) await start(audio.current, (element, source) => {
          attachStream(element, source);
          if (resume > 0) element.currentTime = resume;
          element.playbackRate = playbackRate;
        });
        else await playAudioWithTimeout(audio.current, valid);
      } else {
        audio.current.pause();
        setPlaying(false);
        setBuffering(false);
      }
      if (valid()) {
        progressWatchRef.current = {
          time: Number.isFinite(audio.current.currentTime) ? audio.current.currentTime : resume,
          at: Date.now(),
          seekAt: 0,
          targetTime: null,
        };
        reconcileStop(mixedQueueRef.current || snapshot, '队列已切换');
        if (!isMixed) scheduleSave(true);
        const fmRefillThreshold = id === 'qqmusic' ? 3 : 2;
        if (snapshot.type === 'fm' && snapshot.tracks.length - snapshot.index <= fmRefillThreshold && !fm.current[id]?.error) {
          void deps.loadFm?.(id);
        }
        rollbackRef.current = null;
        if (waitingFill && fillingPlaylist.current === waitingFill && !waitingFill.started) {
          waitingFill.started = true;
          void completePlaylist(waitingFill, p);
        }
        if (isMixed) deps.setCustomPlaylistNotice?.(trialBanner);
        else update(id, { message: trialBanner });
        if (playWantedRef.current && autoOpenStage && deps.audioPrefsRef?.current?.autoOpenStageOnPlay !== false) {
          setView('stage');
        }
        return true;
      }
    } catch (e) {
      if (valid()) {
        deps.stopSmoothFade?.();
        if (isPlayInterruptedError(e)) {
          rollbackRef.current = null;
          const intentionallyPaused = !request.autoplay && songRef.current === targetSong;
          if (intentionallyPaused) {
            reconcileStop(mixedQueueRef.current || snapshot, '队列已切换');
            scheduleSave(true);
          }
          setBuffering(false);
          setPlaying(false);
          const curMsg = workRef.current[id].message;
          if (isMixed) {
            deps.setCustomPlaylistNotice?.(trialBanner);
          } else if (trialBanner || curMsg === '正在获取歌曲…') {
            update(id, { message: trialBanner });
          }
          return intentionallyPaused || undefined;
        }
        stopLx();
        if (resolvedKey) session.forget(resolvedKey);
        // Resource denial arrives before staging a new audio source. An inherited rollback still owns the audio.
        const skip = advance && resolving && isUnavailableResource(e);
        if (skip && !rollbackRef.current) {
          if (isMixed) deps.setCustomPlaylistNotice?.('');
          else update(id, { message: '' });
          return unavailable;
        }
        prior = prior || rollbackRef.current;
        const canRestore =
          prior &&
          rollbackRef.current === prior &&
          identity.current[prior.song.provider].isCurrent(prior.identity) &&
          String(workRef.current[prior.song.provider].profile?.userId || '') ===
            String(prior.song.accountId || '');
        if (canRestore) {
          const failedHandle = qqLocalHandle(audio.current.getAttribute('src'));
          const previousHandle =
            prior.song.provider === 'qqmusic' ? qqLocalHandle(prior.source) : null;
          if (failedHandle && previousHandle && failedHandle !== previousHandle) {
            try {
              await invoke('qq_web_restore_previous', {
                currentHandle: failedHandle,
                previousHandle,
              });
            } catch {
              if (valid()) {
                rollbackRef.current = null;
                if (isMixed) deps.setCustomPlaylistNotice?.('上一首音频会话已失效，请手动重试');
                else update(id, { message: '上一首音频会话已失效，请手动重试' });
              }
              return;
            }
            if (
              !valid() ||
              rollbackRef.current !== prior ||
              !identity.current[prior.song.provider].isCurrent(prior.identity)
            )
              return;
          }
          rollbackRef.current = null;
          audio.current.pause();
          playWantedRef.current = prior.wasPlaying;
          songRef.current = prior.song;
          setSong(prior.song);
          setTrackQuality(prior.trackQuality ?? null);
          settings.current = { ...prior.settings };
          setMode(prior.settings.mode);
          setVolume(prior.settings.volume);
          setMuted(prior.settings.muted);
          audio.current.volume = prior.settings.volume;
          audio.current.muted = prior.settings.muted;
          mixedQueueRef.current = prior.previousMixedQueue ?? null;
          setMixedQueue(prior.previousMixedQueue ?? null);
          saved.current.normal = prior.normal;
          saved.current.fm = prior.fm;
          saved.current.current = prior.current;
          saved.current.resume = prior.resume;
          if (identity.current.qqmusic.isCurrent(prior.qqIdentity)) {
            qqSaved.current.queue = prior.qqQueue;
            qqSaved.current.currentKind = prior.qqCurrentKind;
            qqSaved.current.position = prior.qqPosition;
            qqSaved.current.resume = prior.qqResume;
            qqSaved.current.cleared = prior.qqCleared;
          }
          localSaved.current.resume = prior.localResume ?? null;
          localSaved.current.position = prior.localPosition ?? 0;
          localSaved.current.cleared = prior.localCleared ?? false;
          for (const provider of ['netease', 'qqmusic', 'local']) {
            if (
              prior.stagedQueues[provider] &&
              workRef.current[provider].queue === prior.stagedQueues[provider]
            ) {
              update(provider, { queue: prior.queuesBefore[provider] });
            }
          }
          const message = '新歌曲播放失败，已尝试恢复上一首' +
            (e?.name === 'SupplementError' ? '。' + errorText(e) : '');
          if (isMixed) deps.setCustomPlaylistNotice?.(message);
          else update(id, { message });
          replaceLyrics(prior.lyrics);
          setLyricStatus(prior.lyricStatus);
          setRestoredProgress(prior.restoredProgress);
          listening.current.start({
            provider: prior.song.provider,
            accountId: prior.song.accountId,
            trackId: prior.song.id,
            source: prior.previousQueue?.source || 'unknown',
            // This is a continuation after a failed switch, not a new listen.
            reportable: false,
          });
          const target = audio.current;
          if (/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}$/.test(prior.source)) {
            // A previous LX handle has already been revoked by the switch.
            target.removeAttribute('src');
            target.load();
            queueMicrotask(() => {
              if (valid() && songRef.current === prior.song) {
                void recoverCurrentStream({ position: prior.position, autoplay: prior.wasPlaying, manual: true });
              }
            });
          } else if (prior.source) {
            target.addEventListener(
              'loadedmetadata',
              () => {
                if (valid() && songRef.current === prior.song) {
                  try {
                    target.currentTime = prior.position;
                  } catch {
                    update(prior.song.provider, { message: '上一首播放位置恢复失败' });
                  }
                }
              },
              { once: true }
            );
            target.src = prior.source;
            if (prior.wasPlaying) {
              target.play().catch(() => {
                if (valid() && songRef.current === prior.song) {
                  update(prior.song.provider, { message: '上一首恢复失败，请手动重试' });
                }
              });
            }
          } else {
            target.removeAttribute('src');
            target.load();
          }
          if (!prior.previousMixedQueue) scheduleSave(true);
        } else {
          const failMsg = '播放失败：' + errorText(e);
          if (isMixed) deps.setCustomPlaylistNotice?.(failMsg);
          else update(id, { message: failMsg });
        }
        if (skip) return unavailable;
      }
    } finally {
      if (valid()) {
        if (waitingFill && fillingPlaylist.current === waitingFill && !waitingFill.started)
          cancelPlaylistFill();
        pendingPlay.current = null;
        if (id === 'qqmusic') void deps.refreshQqDiagnostic?.();
      }
    }
  };

  const setStreamMessage = (id, text) => {
    const deps = playbackDepsRef.current;
    if (mixedQueueRef.current) deps.setCustomPlaylistNotice?.(text);
    else update(id, { message: text });
  };

  const recoverCurrentStream = async ({
    position,
    autoplay = true,
    reason = 'auto',
    attempt = 1,
    manual = false,
  } = {}) => {
    const current = songRef.current;
    const a = audio.current;
    if (!current || !a) return false;
    if (pendingPlay.current) return false;
    if (!manual && recoveringRef.current) return false;
    const id = current.provider;
    const w = workRef.current[id];
    if (!w) return false;
    if (id !== 'local' && (w.identityUnknown || current.accountId !== (w.profile?.userId || null))) {
      return false;
    }
    if (!capabilities[id]?.resolvePlayback) return false;

    const timings = getRecoveryTimings();
    const trackKey = `${id}:${current.id}`;
    const tracker = recoveryTrackerRef.current;
    if (manual) {
      cancelRecovery();
      resetRecoveryTracker(tracker, trackKey);
      clearPendingSeek();
    }

    const token = nextPlayback();
    const generation = identity.current[id].current();
    const valid = () =>
      playback.current.isCurrent(token) &&
      identity.current[id].isCurrent(generation) &&
      songRef.current === current;

    recoveringRef.current = true;
    if (autoplay) playWantedRef.current = true;
    setBuffering(true);
    const deps = playbackDepsRef.current;
    deps.stopSmoothFade?.({ restoreVolume: false });

    const rawPos = Number.isFinite(position)
      ? position
      : (progressWatchRef.current.targetTime ?? a.currentTime ?? 0);
    const resumePos = Math.max(0, Number.isFinite(rawPos) ? rawPos : 0);
    progressWatchRef.current.targetTime = resumePos;
    setStreamMessage(id, '音频流中断，正在重新连接…');

    let trialBanner = '';
    let seekApplied = false;
    try {
      if (!manual) {
        // Keep the same token and breakpoint during backoff, even if load() resets currentTime.
        const elapsed = Date.now() - tracker.lastAt;
        const delay = attempt > 1 ? timings.minGapMs * 2 ** (attempt - 2) : 0;
        const gap = tracker.key === trackKey ? timings.minGapMs - elapsed : 0;
        if (Math.max(delay, gap) > 0) {
          if (!await waitForRetry(Math.max(delay, gap)) || !valid()) return true;
        }
        if (!canRecordAutoRecovery(tracker, trackKey, Date.now(), { ...timings, minGapMs: 0 })) {
          throw Error('自动重连次数已用完');
        }
        recordAutoRecovery(tracker, trackKey, Date.now(), timings);
      }
      const p = await getProvider(id);
      if (!valid()) return true;
      const resolved = await withPlaybackTimeout(resolveTrackStream(p, id, current, valid, false, true, autoplay), valid);
      if (!valid()) return true;
      trialBanner = resolved.trialBanner;
      if (trialBanner) listening.current.disqualify();
      setTrackQuality(resolved.nextTrackQuality);

      a.addEventListener(
        'loadedmetadata',
        () => {
          if (!valid()) return;
          if (resumePos > 0) {
            try {
              const clamped = clampResumePosition(resumePos, a.duration);
              a.currentTime = clamped;
              seekApplied = true;
              syncLyric(clamped);
            } catch {}
          }
        },
        { once: true }
      );
      if (resolved.lx) lxRef.current = resolved.lx;
      else {
        attachStream(a, resolved.streamUrl);
        a.load();
      }
      if (playbackRate !== 1) a.playbackRate = playbackRate;
      syncLyric(resumePos);

      if (autoplay) {
        deps.triggerSmoothFade?.(settings.current.volume);
        if (resolved.lx) await resolved.start(a, (element, source) => {
          attachStream(element, source);
          element.load();
          if (resumePos > 0) element.currentTime = resumePos;
          element.playbackRate = playbackRate;
        });
        else await playAudioWithTimeout(a, valid);
        if (!valid()) return true;
        if (resumePos > 0 && !seekApplied && a.readyState >= 1) {
          try {
            const clamped = clampResumePosition(resumePos, a.duration);
            a.currentTime = clamped;
            seekApplied = true;
            syncLyric(clamped);
          } catch {}
        }
      }
      if (valid()) {
        streamBrokenRef.current = false;
        progressWatchRef.current = {
          time: Number.isFinite(a.currentTime) ? a.currentTime : resumePos,
          at: Date.now(),
          seekAt: 0,
          targetTime: null,
        };
        if (!autoplay) setBuffering(false);
        setStreamMessage(id, trialBanner);
      }
    } catch (e) {
      if (valid()) {
        deps.stopSmoothFade?.();
        stopLx();
        streamBrokenRef.current = true;
        progressWatchRef.current.targetTime = resumePos;
        if (!a.paused) a.pause();
        if (e?.name !== 'SupplementError' && !manual && autoplay && id !== 'local' && playWantedRef.current &&
            attempt < timings.maxAttempts &&
            canRecordAutoRecovery(tracker, trackKey, Date.now(), { ...timings, minGapMs: 0 })) {
          recoveringRef.current = false;
          return recoverCurrentStream({ position: resumePos, reason, attempt: attempt + 1 });
        }
        setBuffering(false);
        setPlaying(false);
        setStreamMessage(
          id,
          e?.name === 'SupplementError' ? errorText(e) : mixedQueueRef.current
            ? '音频加载失败，请点击播放重试或切下一首'
            : reason === 'stalled'
              ? '音频流长时间无响应，请点击播放重试或切下一首'
              : '音频加载失败，请重试'
        );
        if (id === 'qqmusic') void deps.refreshQqDiagnostic?.();
      }
    } finally {
      if (playback.current.isCurrent(token)) {
        cancelRecovery();
      }
    }
    return true;
  };

  const commitPendingSeek = () => {
    const target = pendingSeekTargetRef.current;
    if (target == null) {
      scheduleSave(true);
      return;
    }
    clearPendingSeek();
    const a = audio.current;
    const current = songRef.current;
    if (!a || !current) return;
    const shouldPlay = playingRef.current || bufferingRef.current || playWantedRef.current || !a.paused;
    void recoverCurrentStream({
      position: target,
      autoplay: shouldPlay,
      reason: 'manual-seek',
      manual: true,
    });
    scheduleSave(true);
  };

  const seekTo = (value, { commit = true } = {}) => {
    const current = songRef.current;
    if (!current) return;
    if (
      !mixedQueueRef.current &&
      ((saved.current.resume && current.provider === 'netease') ||
        (qqSaved.current.resume && current.provider === 'qqmusic') ||
        (localSaved.current.resume && current.provider === 'local'))
    ) {
      if (!commit) {
        const pending =
          current.provider === 'netease'
            ? saved.current.resume
            : current.provider === 'qqmusic'
              ? qqSaved.current.resume
              : localSaved.current.resume;
        pending.position = value;
        setRestoredProgress(p => (p ? { ...p, position: value } : p));
        scheduleSave();
      }
      return;
    }
    const a = audio.current;
    if (!a) return;
    const now = Date.now();
    const broken =
      isAudioStreamBroken(a, streamBrokenRef.current) ||
      recoveringRef.current ||
      (bufferingRef.current &&
        a.readyState < 3 &&
        progressWatchRef.current.at > 0 &&
        now - progressWatchRef.current.at >= 2500);
    if (broken) {
      pendingSeekTargetRef.current = value;
      progressWatchRef.current.targetTime = value;
      syncLyric(value);
      if (commit) {
        clearPendingSeek();
        const shouldPlay = playingRef.current || bufferingRef.current || playWantedRef.current || !a.paused;
        void recoverCurrentStream({
          position: value,
          autoplay: shouldPlay,
          reason: 'manual-seek',
          manual: true,
        });
        scheduleSave();
      } else {
        if (pendingSeekTimerRef.current) clearTimeout(pendingSeekTimerRef.current);
        const { seekDebounceMs } = getRecoveryTimings();
        pendingSeekTimerRef.current = setTimeout(() => {
          pendingSeekTimerRef.current = null;
          const queued = pendingSeekTargetRef.current;
          if (queued == null || songRef.current !== current) return;
          pendingSeekTargetRef.current = null;
          const curAudio = audio.current;
          if (!curAudio) return;
          const shouldPlay =
            playingRef.current || bufferingRef.current || playWantedRef.current || !curAudio.paused;
          void recoverCurrentStream({
            position: queued,
            autoplay: shouldPlay,
            reason: 'manual-seek',
            manual: true,
          });
        }, seekDebounceMs);
        pendingSeekTimerRef.current?.unref?.();
      }
      return;
    }

    a.currentTime = value;
    progressWatchRef.current.reseeked = false;
    progressWatchRef.current.seekAt = now;
    progressWatchRef.current.targetTime = value;
    syncLyric(value);
    if (commit) scheduleSave();
  };

  const noteAudioProgress = time => {
    const t = Number.isFinite(time) ? time : 0;
    const watch = progressWatchRef.current;
    // load() can queue a zero timeupdate that arrives even after pause cancels recovery.
    if (t === 0 && watch.targetTime > 0 && (recoveringRef.current || streamBrokenRef.current)) return;
    if (Math.abs(t - watch.time) >= 0.05) {
      watch.reseeked = false;
      watch.time = t;
      watch.at = Date.now();
      watch.seekAt = 0;
      // The old source can still report progress while the replacement URL is pending.
      if (!recoveringRef.current) {
        watch.targetTime = null;
        streamBrokenRef.current = false;
      }
    } else if (!watch.at) {
      watch.at = Date.now();
    }
  };

  const noteAudioPlaying = time => {
    const t = Number.isFinite(time) ? time : 0;
    const wasPlaying = playingRef.current;
    setPlaying(true);
    playWantedRef.current = true;
    const watch = progressWatchRef.current;
    // Repeated waiting/playing events at the same position are not progress.
    if (wasPlaying && !watch.seekAt) {
      noteAudioProgress(t);
      return;
    }
    watch.reseeked = false;
    watch.time = t;
    watch.at = Date.now();
    watch.seekAt = 0;
    if (!recoveringRef.current) {
      watch.targetTime = null;
      streamBrokenRef.current = false;
    }
  };

  const noteAudioStallEvent = () => {
    if (!progressWatchRef.current.at) {
      progressWatchRef.current.at = Date.now();
    }
  };

  const noteAudioSeeked = (time, readyAndPlaying) => {
    const t = Number.isFinite(time) ? time : 0;
    if (progressWatchRef.current.reseeked) {
      noteAudioProgress(t);
      return;
    }
    progressWatchRef.current.time = t;
    progressWatchRef.current.at = Date.now();
    if (readyAndPlaying) {
      progressWatchRef.current.seekAt = 0;
      if (!recoveringRef.current) {
        progressWatchRef.current.targetTime = null;
        streamBrokenRef.current = false;
      }
    }
  };

  const handleAudioError = a => {
    if (pendingPlay.current) return Boolean(lxRef.current);
    const current = songRef.current;
    if (!current || !a?.getAttribute?.('src')) return false;
    streamBrokenRef.current = true;
    if (recoveringRef.current) return true;
    const wasActive = playWantedRef.current || !a.paused;
    if (!wasActive) return false;
    const pos = progressWatchRef.current.targetTime ?? a.currentTime;
    void recoverCurrentStream({ position: pos, autoplay: true, reason: 'error', manual: false });
    return true;
  };

  const insertTrack = async track => {
    const current = songRef.current;
    const queue = mixedQueueRef.current || workRef.current[current?.provider]?.queue;
    if (!sameTrack(queue?.tracks[queue.index], current) || sameTrack(track, current) ||
        !track || pendingPlay.current || recoveringRef.current || stopRef.current ||
        playbackDepsRef.current.sleepRef.current.mode !== 'off' ||
        queue.type === 'interlude' || queue.type === 'fm' || queue.source === 'fm' ||
        trackQuality?.isTrial) return;
    const target = workRef.current[track.provider];
    if (target.identityUnknown || target.accountBusy || track.accountId !== (target.profile?.userId || null)) {
      setSkipNotice('账号已变化，请刷新后再插播');
      return;
    }
    const temporary = { type: 'interlude', source: 'interlude', index: 0, tracks: [track] };
    const switched = play(track, temporary, { startAt: 0 });
    const token = playback.current.current();
    if (!(await switched) && playback.current.isCurrent(token)) {
      setSkipNotice('插播失败，请检查歌曲权限或音频来源');
    }
  };

  const returnFromInterlude = async (pause = false) => {
    const mixed = mixedQueueRef.current;
    const context = mixed?.returnTo;
    if (!context || pendingPlay.current) return;
    const { song: original, generation, queue, position, autoplay } = context;
    const id = original.provider;
    const workspace = workRef.current[id];
    if (!identity.current[id].isCurrent(generation) || workspace.identityUnknown ||
        workspace.accountBusy || original.accountId !== (workspace.profile?.userId || null) ||
        (queue.type !== 'custom' && workspace.queue !== queue)) {
      setSkipNotice('原账号或队列已变化，不能自动返回');
      return;
    }
    const switched = play(original, queue, { startAt: position, autoplay: autoplay && !pause, returning: true });
    const token = playback.current.current();
    if (!(await switched) && playback.current.isCurrent(token) && mixedQueueRef.current === mixed) {
      setSkipNotice('原曲暂不可播，可重试返回');
    }
  };

  const advanceQueue = (queue, delta, automatic = false, startIndex) => {
    if (queue.type === 'interlude') {
      if (queue.returnTo) void returnFromInterlude();
      else pauseForSleep();
      return true;
    }
    const stop = message => {
      changeStop(null);
      pauseForSleep();
      setSkipNotice(message);
      scheduleSave(true);
    };
    const plan = stopRef.current;
    if (plan && delta > 0 && isStop(plan, queue.tracks[queue.index])) {
      stop('已收台，播放已暂停');
      return true;
    }
    // Traverse the visible order, wrapping only to reach an earlier occurrence.
    // The user's saved playback mode and shuffle history are not replaced.
    if (plan && !queue.tracks.some(track => isStop(plan, track))) {
      stop('队列已变化，已暂停');
      return true;
    }
    const mode = plan ? 'list-loop' : queueMode(settings.current.mode, queue);
    const round = { providers: new Set(queue.tracks.map(track => track.provider)) };
    const generations = [...round.providers].map(id => [id, identity.current[id].current()]);
    const valid = () => queueAdvance.current === round &&
      generations.every(([id, generation]) => identity.current[id].isCurrent(generation));
    const failed = new Set();
    const visited = new Set();
    const key = track => track && `${track.provider}:${track.id}`;
    const limit = Math.min(queue.tracks.length, 20);
    const choose = (q, index) => {
      // FM 到队尾时由下方的补歌流程接管，不能回到已播曲目。
      if (!plan && (q.type === 'fm' || q.source === 'fm') && delta > 0 && index + 1 >= q.tracks.length) {
        return { index: -1 };
      }
      if (mode === 'shuffle') return shuffleStep(q.tracks, index, q[queueShuffle], delta, automatic, Math.random, failed);
      return { index: automatic && !failed.size && startIndex == null
        ? nextIndex(mode, index, q.tracks.length)
        : manualIndex(mode, index, q.tracks.length, delta) };
    };
    const first = startIndex == null ? choose(queue, queue.index) : { index: startIndex };
    const finish = () => {
      stopLx();
      audio.current.pause();
      setPlaying(false);
      if (stopRef.current) changeStop(null);
      setSkipNotice('队列中暂无可播放的歌曲');
      scheduleSave(true);
    };
    const canRefill = () => delta > 0 && queue.type === 'fm' &&
      fm.current[queue.provider]?.accountId === queue.accountId;
    if (!queue.tracks[first.index] && (!canRefill() || pendingPlay.current)) return false;
    queueAdvance.current = round;
    setSkipNotice('');
    const run = async (q, choice, cursor) => {
      while (valid()) {
        const track = q.tracks[choice.index];
        if (!track) {
          if (canRefill()) {
            const state = fm.current[q.provider];
            const token = playback.current.current();
            state.waitingFor = nextQueue => {
              if (!valid() || !playback.current.isCurrent(token) || pendingPlay.current) return;
              const offset = nextQueue.tracks.findIndex(item => key(item) === key(q.tracks[cursor]));
              void run(nextQueue, { index: offset + 1 }, offset);
            };
            if (automatic) scheduleSave(true);
            if (!state.error) void playbackDepsRef.current.loadFm?.(q.provider);
          } else if (failed.size) finish();
          return;
        }
        if (q.type !== 'fm' && visited.has(choice.index)) {
          finish();
          return;
        }
        visited.add(choice.index);
        const atStop = () => isStop(stopRef.current, track);
        if (failed.has(key(track))) {
          if (atStop()) return stop('收台曲目无法播放，已暂停');
          cursor = choice.index;
          choice = choose(q, cursor);
          continue;
        }
        const next = q.type === 'custom' ? hydrateCustomTrack(track, workRef.current) : track;
        const attempt = play(next, { ...q, index: choice.index }, { shuffleState: choice.state, advance: true });
        const token = playback.current.current();
        const result = await attempt;
        if (!valid() || !playback.current.isCurrent(token)) return;
        if (result !== true && atStop()) return stop('收台曲目无法播放，已暂停');
        if (result !== unavailable) {
          if (failed.size) setSkipNotice(`已跳过 ${failed.size} 首无法播放的歌曲`);
          return;
        }
        failed.add(key(track));
        if (failed.size >= limit) {
          finish();
          return;
        }
        cursor = mode === 'shuffle' ? cursor : choice.index;
        if (q.type === 'fm') {
          const liveTracks = fm.current[q.provider].tracks;
          cursor = liveTracks.findIndex(item => key(item) === key(track));
          q = { ...q, tracks: liveTracks };
        }
        choice = choose(q, cursor);
      }
    };
    void run(queue, first, queue.index);
    return true;
  };

  const skipTrack = delta => {
    const current = songRef.current;
    if (!current) return;
    const mq = mixedQueueRef.current;
    if (
      mq &&
      mq.tracks[mq.index]?.provider === current.provider &&
      mq.tracks[mq.index]?.id === current.id
    ) {
      if (!advanceQueue(mq, delta)) {
        playbackDepsRef.current.setCustomPlaylistNotice?.(delta > 0 ? '暂无下一首' : '暂无上一首');
      }
      return;
    }
    const queue = workRef.current[current.provider].queue;
    if (
      !queue ||
      queue.accountId !== current.accountId ||
      queue.tracks[queue.index]?.id !== current.id
    )
      return;
    if (!advanceQueue(queue, delta)) {
      update(current.provider, { message: delta > 0 ? '暂无下一首' : '暂无上一首' });
    }
  };

  const togglePlayback = () => {
    const current = songRef.current;
    if (!current) return;
    const deps = playbackDepsRef.current;
    const a = audio.current;
    const shouldPause = !a.paused || recoveringRef.current || (lxRef.current && !lxRef.current.committed);
    // Apply explicit transport commands to the incoming track, not just the outgoing audio.
    if (pendingPlay.current) pendingPlay.current.autoplay = !shouldPause;
    if (shouldPause) {
      stopLx();
      playWantedRef.current = false;
      clearPendingSeek();
      clearPlayTimeout();
      if (recoveringRef.current) {
        nextPlayback();
        cancelRecovery();
        setBuffering(false);
        setPlaying(false);
      }
      deps.stopSmoothFade?.();
      a.pause();
      return;
    }
    if (
      (!mixedQueueRef.current &&
        ((saved.current.resume && current.provider === 'netease') ||
          (qqSaved.current.resume && current.provider === 'qqmusic') ||
          (localSaved.current.resume && current.provider === 'local'))) ||
      !a.getAttribute('src')
    ) {
      if (pendingPlay.current) return;
      const q = mixedQueueRef.current || workRef.current[current.provider].queue;
      if (q) play(current, q);
      return;
    }
    if (isAudioStreamBroken(a, streamBrokenRef.current)) {
      if (pendingPlay.current) return;
      const pos = progressWatchRef.current.targetTime ?? a.currentTime;
      void recoverCurrentStream({ position: pos, autoplay: true, reason: 'manual-play', manual: true });
      return;
    }
    playWantedRef.current = true;
    deps.triggerSmoothFade?.(settings.current.volume);
    playAudioWithTimeout(a, () => songRef.current === current)
      .then(() => {
        if (
          songRef.current === current &&
          workRef.current[current.provider].message.startsWith('播放失败：')
        ) {
          update(current.provider, { message: '' });
        }
      })
      .catch(e => {
        deps.stopSmoothFade?.();
        if (songRef.current !== current) return;
        if (isPlayInterruptedError(e)) {
          setBuffering(false);
          return;
        }
        streamBrokenRef.current = true;
        const pos = progressWatchRef.current.targetTime ?? a.currentTime;
        void recoverCurrentStream({
          position: pos,
          autoplay: true,
          reason: 'play-error',
          manual: true,
        }).then(handled => {
          if (!handled && songRef.current === current) {
            update(current.provider, { message: '播放失败：' + errorText(e) });
          }
        });
      });
  };

  const adjustVolume = delta => {
    const a = audio.current;
    if (!a) return;
    playbackDepsRef.current.stopSmoothFade?.({ restoreVolume: false });
    const next = Math.min(1, Math.max(0, Math.round((a.volume + delta) * 100) / 100));
    a.volume = next;
    if (delta > 0 && a.muted) a.muted = false;
    scheduleSave(true);
  };

  const cycleMode = () => {
    if (stopRef.current || mixedQueueRef.current?.type === 'interlude') return;
    const value = PLAYBACK_MODES[(PLAYBACK_MODES.indexOf(settings.current.mode) + 1) % PLAYBACK_MODES.length];
    settings.current.mode = value;
    setMode(value);
    scheduleSave(true);
  };

  const editQueue = (removeIndex, clear = false, id = activeRef.current) => {
    const q = workRef.current[id].queue;
    if (!q || q.type === 'fm' || q.source === 'fm') return;
    if (pendingPlay.current) {
      update(id, { message: '歌曲切换中，请稍后修改队列' });
      return;
    }
    rollbackRef.current = null;
    const current = songRef.current;
    const removesCurrent = current?.provider === id && (clear || removeIndex === q.index);
    if (clear || removesCurrent) cancelPlaylistFill(id);
    const tracks = clear ? [] : q.tracks.filter((_, index) => index !== removeIndex);
    let next = null;
    if (tracks.length) {
      const index = Math.min(q.index - (removeIndex < q.index ? 1 : 0), tracks.length - 1);
      next = { ...q, tracks, index };
    }
    if (removesCurrent) {
      stopLx();
      playWantedRef.current = false;
      resetPlaybackWatch('', 0);
      listening.current.settle();
      listening.current.clear();
      audio.current.pause();
      audio.current.removeAttribute('src');
      audio.current.load();
      songRef.current = null;
      setSong(null);
      setTrackQuality(null);
      setPlaying(false);
      replaceLyrics([]);
      setLyricStatus('idle');
      setRestoredProgress(null);
      if (id === 'netease') saved.current.resume = null;
      else if (id === 'qqmusic') qqSaved.current.resume = null;
      else localSaved.current.resume = null;
    }
    if (current?.provider === id) reconcileStop(next, '收台曲目已移除', removesCurrent);
    update(id, { queue: next });
    if (id === 'netease') {
      saved.current.normal = next;
      if (removesCurrent || !next) saved.current.current = null;
      else if (saved.current.current?.kind === 'normal') {
        saved.current.current = { ...saved.current.current, index: next.index };
      }
    } else if (id === 'qqmusic') {
      qqSaved.current.queue = next;
      qqSaved.current.cleared = !next;
      qqSaved.current.currentKind = null;
      if (!next) qqSaved.current.position = 0;
    } else {
      localSaved.current.cleared = !next;
      if (!next || removeIndex === q.index) {
        localSaved.current.position = 0;
        localSaved.current.resume = null;
      }
    }
    setConfirmClear(false);
    scheduleSave(true);
  };

  const editMixedQueue = (removeIndex, clear = false) => {
    const mq = mixedQueueRef.current;
    if (!mq) return;
    if (pendingPlay.current) {
      playbackDepsRef.current.setCustomPlaylistNotice?.('歌曲切换中，请稍后修改队列');
      return;
    }
    rollbackRef.current = null;
    const current = songRef.current;
    const removesCurrent =
      clear ||
      (current &&
        mq.tracks[removeIndex]?.provider === current.provider &&
        mq.tracks[removeIndex]?.id === current.id &&
        mq.index === removeIndex);
    const tracks = clear ? [] : mq.tracks.filter((_, index) => index !== removeIndex);
    let next = null;
    if (tracks.length) {
      const index = clear ? 0 : Math.min(mq.index - (removeIndex < mq.index ? 1 : 0), tracks.length - 1);
      next = { ...mq, tracks, index };
    }
    if (removesCurrent) {
      stopLx();
      playWantedRef.current = false;
      resetPlaybackWatch('', 0);
      playbackDepsRef.current.stopSmoothFade?.();
      listening.current.settle();
      listening.current.clear();
      audio.current.pause();
      audio.current.removeAttribute('src');
      audio.current.load();
      songRef.current = null;
      setSong(null);
      setTrackQuality(null);
      setPlaying(false);
      replaceLyrics([]);
      setLyricStatus('idle');
      setRestoredProgress(null);
    }
    reconcileStop(next, '收台曲目已移除', removesCurrent);
    mixedQueueRef.current = next;
    setMixedQueue(next);
    setConfirmClear(false);
  };

  const reorderQueue = (fromIndex, toIndex, id = activeRef.current) => {
    const q = workRef.current[id].queue;
    if (!q || q.type === 'fm' || q.source === 'fm') return;
    if (pendingPlay.current) {
      update(id, { message: '歌曲切换中，请稍后修改队列' });
      return;
    }
    const reordered = reorderQueueTracks(q.tracks, q.index, fromIndex, toIndex);
    if (!reordered) return;
    rollbackRef.current = null;
    const next = { ...q, tracks: reordered.tracks, index: reordered.index };
    update(id, { queue: next });
    if (id === 'netease') {
      saved.current.normal = next;
      if (saved.current.current?.kind === 'normal') {
        saved.current.current = { ...saved.current.current, index: next.index };
      }
    } else if (id === 'qqmusic') {
      qqSaved.current.queue = next;
    }
    scheduleSave(true);
  };

  const reorderMixedQueue = (fromIndex, toIndex) => {
    const mq = mixedQueueRef.current;
    if (!mq) return;
    if (pendingPlay.current) {
      playbackDepsRef.current.setCustomPlaylistNotice?.('歌曲切换中，请稍后修改队列');
      return;
    }
    const reordered = reorderQueueTracks(mq.tracks, mq.index, fromIndex, toIndex);
    if (!reordered) return;
    rollbackRef.current = null;
    const next = { ...mq, tracks: reordered.tracks, index: reordered.index };
    mixedQueueRef.current = next;
    setMixedQueue(next);
  };

  useEffect(() => {
    const flush = () => {
      if (saved.current.timer) {
        clearTimeout(saved.current.timer);
        saved.current.timer = null;
      }
      saveNow();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      cancelPlaylistFill();
      nextPlayback();
      cancelRecovery();
      clearPendingSeek();
      clearPlayTimeout();
    };
  }, []);

  // Startup already has a timeout. Only monitor an active track, including
  // rebuffering, so a late waiting/stalled event cannot restart a paused clock.
  const hostWatch = capabilities.desktop?.playbackWatch;
  useEffect(() => {
    if (!song || !playing) return undefined;
    const { intervalMs, stallTimeoutMs, seekStallTimeoutMs } = getRecoveryTimings();
    const check = () => {
      const a = audio.current;
      const curSong = songRef.current;
      if (!a || !curSong || a.paused || a.ended || pendingPlay.current || recoveringRef.current) return;
      const watch = progressWatchRef.current;
      if (!playWantedRef.current) return;
      const currentTime = a.currentTime;
      if (Math.abs(currentTime - watch.time) >= 0.05) {
        noteAudioProgress(currentTime);
        return;
      }
      const now = Date.now();
      const triggered = shouldTriggerStallRecovery({
        paused: a.paused,
        ended: a.ended,
        seeking: a.seeking,
        buffering: bufferingRef.current,
        readyState: a.readyState,
        currentTime,
        lastTime: watch.time,
        lastProgressAt: watch.at,
        seekAt: watch.seekAt,
        now,
        stallTimeoutMs,
        seekStallTimeoutMs,
      });
      if (!triggered) {
        // Once per freeze, without moving the deadline for a full reconnect.
        if (!watch.reseeked && !watch.seekAt && watch.targetTime == null && watch.at > 0 &&
            now - watch.at >= stallTimeoutMs / 2 && canReseekBufferedAudio(a)) {
          watch.reseeked = true;
          try { a.currentTime = currentTime; } catch { /* Reconnect at the original deadline. */ }
        }
        return;
      }
      streamBrokenRef.current = true;
      const resumeAt = watch.targetTime ?? a.currentTime;
      void recoverCurrentStream({
        position: resumeAt,
        autoplay: true,
        reason: 'stalled',
        manual: false,
      }).then(handled => {
        if (!handled && songRef.current === curSong && !pendingPlay.current) {
          setBuffering(false);
          setStreamMessage(curSong.provider, '音频流长时间无响应，请点击播放重试或切下一首');
        }
      });
    };
    return watchPlaybackClock(check, intervalMs, hostWatch ? () => invoke('playback_watch_tick') : null);
  }, [playing, song, hostWatch]);

  // Wake on the next lyric boundary, rechecking the media clock after stalls and seeks.
  useEffect(() => {
    const media = audio.current;
    if (!playing || !lyrics.length || !media) return undefined;
    let timer;
    let waiting = false;
    const clear = () => clearTimeout(timer);
    const schedule = () => {
      clear();
      if (document.hidden || waiting || media.paused || media.seeking) return;
      const next = lyrics[lyricIndexStore.getSnapshot() + 1];
      if (!next || media.playbackRate <= 0) return;
      const delay = 1000 * (next.at - media.currentTime) / (media.playbackRate || 1);
      timer = setTimeout(refresh, Math.max(12, Math.min(60000, delay)));
    };
    const refresh = () => {
      syncLyric(media.currentTime);
      schedule();
    };
    const resume = () => { waiting = false; refresh(); };
    const hold = () => { waiting = true; clear(); };
    const events = { playing: resume, waiting: hold, seeking: clear, seeked: resume, ratechange: refresh };
    const unsub = lyricIndexStore.subscribe(schedule);
    for (const [event, handler] of Object.entries(events)) media.addEventListener(event, handler);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      clear();
      unsub();
      for (const [event, handler] of Object.entries(events)) media.removeEventListener(event, handler);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [playing, lyrics, lyricIndexStore, song]);

  useEffect(() => {
    if (showQueue) {
      document.querySelector('.queue-item.selected')?.scrollIntoView?.({
        block: 'nearest',
        behavior: 'auto',
      });
    }
  }, [showQueue, activeProvider, song]);

  useEffect(() => {
    const session = navigator.mediaSession;
    updateMediaSession(session, globalThis.MediaMetadata, song, playing);
    return installMediaSession(session, {
      play: () => {
        if (audio.current?.paused) togglePlayback();
      },
      pause: () => {
        if (audio.current && (!audio.current.paused || (lxRef.current && !lxRef.current.committed))) togglePlayback();
      },
      previoustrack: () => skipTrack(-1),
      nexttrack: () => skipTrack(1),
    });
  }, [song, playing]);

  return {
    song,
    setSong,
    songRef,
    playing,
    setPlaying,
    buffering,
    setBuffering,
    restoredProgress,
    setRestoredProgress,
    trackQuality,
    setTrackQuality,
    lyrics,
    lyricsRef,
    lyricIndexStore,
    lyricStatus,
    setLyricStatus,
    mode,
    volume,
    setVolume,
    muted,
    setMuted,
    settings,
    playbackRate,
    changePlaybackRate,
    saved,
    qqSaved,
    localSaved,
    audio,
    pendingPlay,
    playback,
    showQueue,
    setShowQueue,
    confirmClear,
    setConfirmClear,
    playWantedRef,
    syncLyric,
    replaceLyrics,
    loadLyricsFor,
    saveNow,
    scheduleSave,
    restoreSaved,
    restoreQq,
    play,
    advanceQueue,
    stopAfter,
    stopPlan,
    insertTrack,
    returnFromInterlude,
    pauseForSleep,
    cancelQueueAdvance,
    skipNotice,
    cancelPlaylistFill,
    skipTrack,
    togglePlayback,
    seekTo,
    commitPendingSeek,
    recoverCurrentStream,
    noteAudioProgress,
    noteAudioPlaying,
    noteAudioStallEvent,
    noteAudioSeeked,
    handleAudioError,
    adjustVolume,
    cycleMode,
    editQueue,
    editMixedQueue,
    reorderQueue,
    reorderMixedQueue,
    clearProviderSavedState,
    stopProviderPlayback,
  };
}
