import { useAggregateSearch } from './hooks/useAggregateSearch.js';
import { installed, enabledSources, storePlugins, providerId, sourceProvider, pluginCaps } from './source-plugins.js';
import { useDelayedProgress } from './hooks/useUiTiming.js';
import { ActionMenu } from './components/ActionMenu.jsx';
import { WeeklyReport } from './components/WeeklyReport.jsx';
import { makeFmState } from './playback-state.js';
import React, { Suspense, lazy, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import * as defaultProviders from './providers.js';
import { createListeningDays } from './listening-days.js';
import { ListeningTracker as DefaultListeningTracker } from './listening.js';
import {
  accentFor,
  isOwnedPlaylist,
} from './utils/format.js';
import { PlaylistCover, InlineNotice } from './components/Artwork.jsx';
import { PlaylistStorageNotice } from './components/PlaylistStorageNotice.jsx';
import { Icon } from './components/Icons.jsx';
import { DiscoverHome } from './components/DiscoverHome.jsx';
import { AppHeader } from './components/AppHeader.jsx';
import { MomentsDialog } from './components/MomentsDialog.jsx';
import { belongsToWorkspace, momentFor, momentTarget } from './moments.js';
import { LibraryBar } from './components/LibraryBar.jsx';
import {
  SongList,
  TrackListSkeleton,
  BrowseCardsSkeleton,
  EmptyState,
  LocalEmptyState,
  NowPanel,
  SearchCategoryBar,
  SearchCategoryResults,
} from './components/LibraryContent.jsx';
import { RadioStage } from './components/RadioStage.jsx';
import { FloatingDock } from './components/FloatingDock.jsx';
import { LyricPanel } from './components/LyricPanel.jsx';
const SettingsPage = lazy(() =>
  import('./components/SettingsPage.jsx').then(mod => ({ default: mod.SettingsPage }))
);
import {
  QueueDrawer,
  QqAuthDialog,
  CloseBehaviorDialog,
  QrDialog,
  PlaylistPickerDialog,
  GlobalShortcutsDialog,
  AppUpdateDialog,
} from './components/Overlays.jsx';
import {
  customTrackKey,
  filterCustomPlaylistTracks,
  summarizeCustomPlaylistSources,
  hydrateCustomTrack,
} from './custom-playlists.js';
import { FALLBACK_APP_VERSION } from './updater.js';
import { useUpdater } from './hooks/useUpdater.js';
import { useCustomPlaylists } from './hooks/useCustomPlaylists.js';
import { useDesktopControls } from './hooks/useDesktopControls.js';
import { useLocalLibrary } from './hooks/useLocalLibrary.js';
import { useThemeAndAudioPrefs } from './hooks/useThemeAndAudioPrefs.js';
import { useLibraryBrowse } from './hooks/useLibraryBrowse.js';
import { usePlayback } from './hooks/usePlayback.js';
import { useAccounts } from './hooks/useAccounts.js';
import { usePageTransitions } from './hooks/usePageTransitions.js';
import { useSearchSuggest } from './hooks/useSearchSuggest.js';
import { useNeteaseListeningReport } from './hooks/useNeteaseListeningReport.js';

const makeWorkspace = () => ({
  query: '',
  songs: [],
  title: '发现音乐',
  profile: null,
  lists: [],
  recommendLists: null,
  queue: null,
  message: '搜索歌曲，开始聆听',
  listStatus: '',
  storageStatus: '',
  accountBusy: false,
  identityUnknown: true,
  page: 0,
  searchQuery: '',
  searchType: 1,
  searchTotal: null,
  searchItems: [],
  searching: false,
  trackOrigin: 'unknown',
  listPage: 0,
  listsBusy: false,
  qqPlaylist: null,
  qqTrackPage: 0,
  qqHasMore: null,
});

function useProviderRequests(latestRequest) {
  const requests = useRef(null);
  if (!requests.current) {
    requests.current = { netease: latestRequest(), qqmusic: latestRequest(), local: latestRequest() };
  }
  return requests;
}

const errorText = e => (typeof e?.message === 'string' && e.message.trim()) || '操作失败，请稍后重试';

export function App({
  providers = defaultProviders,
  ListeningTracker = DefaultListeningTracker,
  initialRequiredVersion,
} = {}) {
  const { desktop } = providers;
  const canAppUpdater = Boolean(providers.capabilities?.desktop?.appUpdater && desktop?.updaterConfigGet);
  const flushPlayer = useRef(null);
  const pendingSave = useRef(null);
  const updater = useUpdater({
    canAppUpdater,
    desktop,
    errorText,
    initialRequiredVersion,
    beforeInstall: () => flushPlayer.current?.() ?? pendingSave.current,
    onRequired: () => { pendingSave.current = flushPlayer.current?.(true); },
  });
  // The host returns the verified local floor before any player hooks mount.
  if (updater.updateConfig.requiredVersion) {
    return (
      <div className="app">
        <AppUpdateDialog
          open
          config={updater.updateConfig}
          state={updater.updateState}
          busy={updater.updaterBusy}
          onCheck={() => updater.runUpdateCheck()}
          onDownload={updater.startUpdateDownload}
          onInstall={updater.installDownloadedUpdate}
          onSwitchSourceAndRetry={updater.handleSwitchSourceAndRetry}
          onExit={async () => {
            await pendingSave.current;
            await desktop.updaterExit().catch(() => updater.runUpdateCheck());
          }}
        />
      </div>
    );
  }
  return <PlayerApp providers={providers} ListeningTracker={ListeningTracker} updater={updater} flushPlayer={flushPlayer} />;
}

function PlayerApp({ providers, ListeningTracker, updater, flushPlayer }) {
  const { recommendationCapabilities, platformFlavor, latestRequest, desktop, local } = providers;
  const [plugins, setPlugins] = useState(installed);
  const sources = useMemo(() => enabledSources(plugins), [plugins]);
  const capabilities = useMemo(() => ({
    ...providers.capabilities,
    ...Object.fromEntries(sources.map(p => [providerId(p), { ...pluginCaps, label: p.metadata.name }])),
  }), [providers.capabilities, sources]);
  const getProvider = useMemo(() => async id => {
    if (!id?.startsWith('plugin:')) return providers.getProvider(id);
    const plugin = enabledSources(installed()).find(p => providerId(p) === id);
    if (!plugin) throw Error('该音源已停用');
    return sourceProvider(plugin);
  }, [providers]);
  const canGlobalShortcuts = Boolean(capabilities?.desktop?.globalShortcuts && desktop?.globalShortcutsGet);
  const canDesktopLyric = Boolean(capabilities?.desktop?.desktopLyric && desktop?.desktopLyricGet);
  const canAppUpdater = Boolean(capabilities?.desktop?.appUpdater && desktop?.updaterConfigGet);
  const canLocalLibrary = Boolean(capabilities?.local?.getTracks && local?.getFolders);
  const canLocalCover = Boolean(capabilities?.local?.getCover && local?.getCover);
  const canCustomPlaylistsStorage = Boolean(
    capabilities?.desktop?.customPlaylistsStorage &&
      desktop?.customPlaylistsLoad &&
      desktop?.customPlaylistsSave
  );
  const canAutostart = Boolean(
    capabilities?.desktop?.autostart && desktop?.autostartGet && desktop?.autostartSet
  );
  const canFeedback = Boolean(capabilities?.desktop?.feedback && desktop?.feedbackSubmit);
  const canUseQq = capabilities?.qqmusic?.available !== false;
  const canChooseCloseBehavior = capabilities?.desktop?.closeBehavior !== false;

  const [view, setView] = useState('library');
  const [settingsSection, setSettingsSection] = useState('general');
  const [showNowDetails, setShowNowDetails] = useState(false);
  const [sideExpanded, setSideExpanded] = useState(false);
  const [selectedTrack, setSelectedTrack] = useState(null);
  const [batchSelection, setBatchSelection] = useState(null);

  const makeLocalWorkspace = () => ({
    ...makeWorkspace(),
    title: '全部本地歌曲',
    profile: { userId: 'local', nickname: '本地曲库' },
    identityUnknown: false,
    message: '',
    trackOrigin: 'local',
  });

  const [activeProvider, setActiveProvider] = useState('netease');
  const activeRef = useRef('netease');
  const [workspaces, setWorkspaces] = useState(() => ({
    netease: makeWorkspace(),
    qqmusic: makeWorkspace(),
    local: makeLocalWorkspace(),
  }));
  const workRef = useRef(workspaces);

  const update = (id, patch) => {
    const next = { ...workRef.current, [id]: { ...workRef.current[id], ...patch } };
    workRef.current = next;
    setWorkspaces(next);
  };

  const workspace = workspaces[activeProvider];
  // 请求期间只预览目标分类，失败或取消后沿用上一次成功的列表和分页。
  const ws = workspace.searching
    ? { ...workspace, trackOrigin: 'search', searchType: workspace.pendingSearchType, qqPlaylist: null, qqTrackPage: 0 }
    : workspace;
  const {
    query,
    songs,
    title,
    profile,
    lists,
    recommendLists,
    message,
    listStatus,
    accountBusy,
    identityUnknown,
  } = ws;
  const [mixedQueue, setMixedQueue] = useState(null);
  const mixedQueueRef = useRef(null);

  const listening = useRef(null);
  if (!listening.current) listening.current = new ListeningTracker();

  const fm = useRef(null);
  if (!fm.current) fm.current = { netease: makeFmState(), qqmusic: makeFmState() };
  const searchInput = useRef(null);

  const recommendation = useRef(latestRequest());
  const browse = useProviderRequests(latestRequest);
  const account = useProviderRequests(latestRequest);
  const identity = useProviderRequests(latestRequest);
  const qrRequest = useRef(latestRequest());
  const neteaseListening = useNeteaseListeningReport({
    supported: capabilities.netease.reportListening,
    workspace: workspaces.netease,
    workRef,
    identity,
    listening,
    getProvider,
  });

  const tagged = (items, id, accountId) => items.map(item => ({ ...item, provider: id, accountId }));
  const sampleListening = a => {
    if (a && !a.seeking) listening.current.progress(a.currentTime, performance.now(), a.playbackRate);
  };
  const playbackDepsRef = useRef({});
  const {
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
    syncLyric,
    replaceLyrics,
    loadLyricsFor,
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
    noteAudioProgress,
    noteAudioPlaying,
    noteAudioStallEvent,
    noteAudioSeeked,
    handleAudioError,
    playWantedRef,
    adjustVolume,
    cycleMode,
    editQueue,
    editMixedQueue,
    reorderQueue,
    reorderMixedQueue,
    clearProviderSavedState,
    stopProviderPlayback,
  } = usePlayback({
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
    prepareNeteaseFirstStream: neteaseListening?.prepareFirstStream,
    sampleListening,
    fm,
    identity,
    errorText,
    playbackDepsRef,
  });

  const [listeningDays] = useState(createListeningDays);
  useEffect(() => listeningDays.attach(audio.current), [audio, listeningDays]);

  const {
    sleepMode,
    setSleepMode,
    sleepRef,
    selectSleepMode: selectTimer,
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
    handleChangeTheme,
    handleChangeAmbient,
    currentAccentRef,
  } = useThemeAndAudioPrefs({
    onSleepElapsed: pauseForSleep,
    audio,
    settings,
    song,
    songRef,
    activeRef,
    canLocalCover,
    local,
    update,
    onAccentChange: () => {
      if (desktopLyricRef.current.enabled && desktopLyricRef.current.style?.theme === 'accent') {
        triggerDesktopLyricSync();
      }
    },
  });

  const {
    closeMode,
    trayAvailable,
    closeDialog,
    setCloseDialog,
    closeError,
    closeBusy,
    chooseClose,
    handleChooseCloseMode,
    autostartEnabled,
    autostartBusy,
    autostartError,
    handleToggleAutostart,
    globalShortcuts,
    showShortcuts,
    setShowShortcuts,
    shortcutsBusy,
    shortcutsError,
    setShortcutsError,
    updateGlobalShortcuts,
    desktopLyric,
    desktopLyricRef,
    desktopLyricBusy,
    desktopLyricError,
    triggerDesktopLyricSync,
    toggleDesktopLyric,
    toggleDesktopLyricLock,
    updateDesktopLyricStyle,
  } = useDesktopControls({
    canChooseCloseBehavior,
    canAutostart,
    canGlobalShortcuts,
    canDesktopLyric,
    desktop,
    song,
    lyrics,
    playing,
    playbackRate,
    lyricStatus,
    audio,
    lyricIndexStore,
    currentAccentRef,
    errorText,
    beforeExit: async () => {
      scheduleSave(true);
      await saved.current.chain.catch(() => {});
    },
    shortcutActions: {
      togglePlayback,
      prevTrack: () => skipTrack(-1),
      nextTrack: () => skipTrack(1),
      volumeUp: () => adjustVolume(0.05),
      volumeDown: () => adjustVolume(-0.05),
    },
  });

  const {
    localFolders,
    localActiveFolderId,
    localActiveFolderRef,
    localTotal,
    localHasMore,
    localUnavailableIds,
    localBusy,
    localTracksRef,
    localInitRef,
    applyLocalView,
    initLocalLibrary,
    pickLocalFolder,
    removeLocalFolder,
    scanLocalLibrary,
    selectLocalFolder,
    loadMoreLocalTracks,
  } = useLocalLibrary({
    canLocalLibrary,
    canLocalCover,
    capabilities,
    local,
    workRef,
    update,
    songRef,
    pendingPlay,
    setSong,
    setRestoredProgress,
    setLyricStatus,
    loadLyricsFor,
    localSaved,
    errorText,
  });

  const {
    pickerTrack,
    setPickerTrack,
    pickerBusyId,
    setPickerBusyId,
    pickerError,
    setPickerError,
    customPlaylists,
    activeCustomPlaylistId,
    setActiveCustomPlaylistId,
    customPlaylistFilter,
    setCustomPlaylistFilter,
    customPlaylistNotice: rawCustomNotice,
    setCustomPlaylistNotice,
    renamingCustomPlaylist,
    setRenamingCustomPlaylist,
    renameCustomDraft,
    setRenameCustomDraft,
    confirmDeleteCustom,
    setConfirmDeleteCustom,
    customImportStatus,
    customPlaylistStorage,
    activeCustomPlaylist,
    customTotalTracks,
    openPlaylistPicker,
    handleCreateCustomPlaylist,
    handleOpenCustomPlaylist,
    handleRenameCustomPlaylist,
    handleDeleteCustomPlaylist,
    handleAddTrackToCustom,
    handleCreateAndAddCustom,
    handleRemoveTrackFromCustom,
    handleExportCustomPlaylists,
    handleImportCustomPlaylists,
  } = useCustomPlaylists({
    canCustomPlaylistsStorage,
    desktop,
    activeRef,
    view,
    setView,
    update,
    mixedQueueRef,
    setMixedQueue,
  });

  const { appRef, surfaceRef, keepStage, libraryVisible } =
    usePageTransitions(view, settingsSection);

  const batchScope = JSON.stringify([
    libraryVisible ? 'library' : view, activeProvider, activeCustomPlaylistId, customPlaylistFilter,
    browse.current[activeProvider].current(),
    activeProvider === 'local' ? [localActiveFolderId, query] : [profile?.userId, identityUnknown],
  ]);
  const batch = batchSelection?.scope === batchScope ? batchSelection : null;
  if (batchSelection && !batch) {
    setBatchSelection(null);
    if (Array.isArray(pickerTrack)) setPickerTrack(null);
  }
  const exitBatchSelection = () => {
    setBatchSelection(null);
    if (Array.isArray(pickerTrack)) setPickerTrack(null);
  };

  const {
    updateConfig,
    updateState,
    channelVersions,
    showUpdaterDialog,
    setShowUpdaterDialog,
    updaterBusy,
    updateSummary,
    updateAttention,
    refreshChannelVersions,
    runUpdateCheck,
    handleChangeUpdateChannel,
    handleChangeUpdateSource,
    handleSaveCustomMirror,
    handleToggleAutoCheck,
    handleSkipUpdateVersion,
    handleSwitchSourceAndRetry,
    startUpdateDownload,
    installDownloadedUpdate,
  } = updater;
  React.useLayoutEffect(() => {
    flushPlayer.current = async stop => {
      if (stop && audio.current && !audio.current.paused) audio.current.pause();
      scheduleSave(true);
      await saved.current.chain.catch(() => {});
    };
    return () => { flushPlayer.current = null; };
  });

  const {
    searchHistory,
    clearProviderSearchHistory,
    neteaseQuality,
    qualityRef,
    qqQuality,
    qqQualityRef,
    likedIds,
    likedBusyIds,
    fmTrashBusy,
    fmStageProvider,
    setFmStageProvider,
    removingTrackKey,
    confirmRecent,
    setConfirmRecent,
    resetNeteaseBrowseState,
    loadLikedIds,
    search,
    openRecent,
    recordRecent,
    clearRecent,
    openList,
    trackRestore,
    createHomeLoader,
    loadFm,
    retryFm,
    openFm,
    changeNeteaseQuality,
    changeQqQuality,
    toggleLike,
    trashCurrentFmTrack,
    addTrackToPlaylist,
    removeTrackFromCurrentPlaylist,
  } = useLibraryBrowse({
    recommendationCapabilities,
    qqSaved,
    getProvider,
    capabilities,
    activeRef,
    workRef,
    update,
    songRef,
    audio,
    listening,
    playback,
    browse,
    identity,
    account,
    recommendation,
    fm,
    saved,
    scheduleSave,
    tagged,
    errorText,
    setView,
    setSong,
    setTrackQuality,
    setPlaying,
    replaceLyrics,
    setLyricStatus,
    setRestoredProgress,
    applyLocalView,
    localTracksRef,
    localActiveFolderRef,
    pickerTrack,
    setPickerTrack,
    pickerBusyId,
    setPickerBusyId,
    setPickerError,
    setActiveCustomPlaylistId,
    advanceQueue,
    cancelQueueAdvance,
    cancelPlaylistFill,
  });

  const {
    qr,
    qqWebOpen,
    qqLoginNotice,
    qqDiagnostic,
    qqDiagnosticEnabled,
    refreshQqDiagnostic,
    toggleQqDiagnostic,
    loadLists,
    restore,
    closeQr,
    login,
    cancelQqWeb,
    completeQqWeb,
    logout,
  } = useAccounts({
    getProvider,
    qqWorkspace: workspaces.qqmusic,
    qqSaved,
    setFmStageProvider,
    capabilities,
    platformFlavor,
    canUseQq,
    activeRef,
    workRef,
    update,
    account,
    identity,
    browse,
    qrRequest,
    fm,
    listening,
    saved,
    playback,
    errorText,
    clearProviderSavedState,
    stopProviderPlayback,
    cancelPlaylistFill,
    restoreSaved: trackRestore('netease', restoreSaved),
    restoreQq: trackRestore('qqmusic', restoreQq),
    loadLikedIds,
    resetNeteaseBrowseState,
    clearPicker: () => {
      setPickerTrack(null);
      setPickerBusyId(null);
      setPickerError('');
    },
  });

  const selectSleepMode = mode => {
    stopAfter(null);
    selectTimer(mode);
  };

  playbackDepsRef.current = {
    selectSleepMode: selectTimer,
    sleepRef,
    stopSmoothFade,
    triggerSmoothFade,
    audioPrefsRef,
    localInitRef,
    setCustomPlaylistNotice,
    qualityRef,
    qqQualityRef,
    setFmStageProvider,
    loadFm,
    refreshQqDiagnostic,
  };

  const setQuery = value => {
    if (activeRef.current === 'local') {
      applyLocalView(localTracksRef.current, localActiveFolderRef.current, value);
    } else {
      update(activeRef.current, { query: value });
    }
  };

  function ensurePlugin(id) {
    for (const requests of [browse, identity, account]) requests.current[id] ??= latestRequest();
    if (!workRef.current[id]) update(id, {
      ...makeWorkspace(), identityUnknown: false, profile: {userId:id, nickname:capabilities[id].label},
    });
  }
  const aggregate = useAggregateSearch({ plugins, capabilities, getProvider, workRef, ensurePlugin });
  const searchScope = aggregate.enabled ? 'all' : activeProvider;
  const searchQuery = aggregate.enabled ? aggregate.query : query;
  const changeQuery = aggregate.enabled ? aggregate.setQuery : setQuery;
  const history = aggregate.enabled ? aggregate.history : searchHistory[activeProvider];
  const clearHistory = aggregate.enabled ? aggregate.clearHistory : () => clearProviderSearchHistory(activeProvider);
  const toggleAggregate = () => {
    if (aggregate.enabled) aggregate.close();
    else aggregate.open(query);
    setTimeout(() => searchInput.current?.focus(), 0);
  };

  const switchProvider = id => {
    aggregate.close();
    setActiveCustomPlaylistId(null);
    setRenamingCustomPlaylist(false);
    setConfirmDeleteCustom(false);
    if (view === 'settings') setView('library');
    if (activeRef.current !== id) {
      cancelPlaylistFill();
      cancelQueueAdvance();
      const prevId = activeRef.current;
      if (fm.current[prevId]) fm.current[prevId].autoStart = false;
      setFmStageProvider(null);
      recommendation.current.next();
    }
    if (id.startsWith('plugin:')) {
      ensurePlugin(id);
      const token = account.current[id].next();
      update(id, {listStatus:'正在加载歌单…'});
      getProvider(id).then(p => p.getPlaylists()).then(lists => {
        if (account.current[id].isCurrent(token)) update(id, {lists, listStatus:lists.length ? '' : '暂无歌单'});
      }).catch(e => {
        if (account.current[id].isCurrent(token)) update(id, {listStatus:String(e.message || e)});
      });
    }
    activeRef.current = id;
    setActiveProvider(id);
    if (id === 'local') {
      void initLocalLibrary();
      return;
    }
    const workspace = workRef.current[id];
    if (workspace.identityUnknown && !workspace.accountBusy && !workspace.qqIssue) restore(id);
  };

  const hasCloseDialog = Boolean(closeDialog);
  const hasUpdaterDialog = Boolean(showUpdaterDialog);
  const hasPickerTrack = Boolean(pickerTrack);
  const hasQr = Boolean(qr);
  const [weekly, setWeekly] = useState(false);
  const [moments, setMoments] = useState(null);
  const makeMomentDraft = at =>
    trackQuality?.isTrial || pendingPlay.current ? null : momentFor(song, at);
  const canSaveLyricMoment = () => {
    const draft = lyrics.length ? makeMomentDraft(0) : null;
    return Boolean(draft && belongsToWorkspace(draft, workRef.current));
  };
  const openMoments = (at = restoredProgress?.position ?? audio.current?.currentTime, lyricSnapshot) => {
    // The song may advance while the user writes a note or selects lyrics.
    setMoments({ draft: makeMomentDraft(at), lyricSnapshot });
  };
  const searchOverlayBlocking = Boolean(
    hasCloseDialog ||
      weekly ||
      moments ||
      confirmClear ||
      showQueue ||
      showShortcuts ||
      hasUpdaterDialog ||
      hasPickerTrack ||
      hasQr ||
      qqWebOpen ||
      confirmRecent
  );

  const {
    searchFocus,
    items: suggestItems,
    loading: suggestLoading,
    activeIndex: suggestActiveIndex,
    setActiveIndex: setSuggestActiveIndex,
    openSearchFocus,
    closeSearchFocus,
    selectSuggestion,
    submitSearch,
    onCompositionStart: onSearchCompositionStart,
    onCompositionEnd: onSearchCompositionEnd,
  } = useSearchSuggest({
    activeProvider: searchScope,
    view,
    query: searchQuery,
    setQuery: changeQuery,
    search: aggregate.enabled ? (...args) => {
      if (libraryRef.current) libraryRef.current.scrollTop = 0;
      aggregate.search(...args);
    } : search,
    searchHistory: history,
    localTracks: localTracksRef.current,
    getProvider,
    latestRequest,
    overlayBlocking: searchOverlayBlocking,
  });

  // 模态弹窗焦点陷阱与关闭返还焦点
  useEffect(() => {
    const selector = hasCloseDialog
      ? '.lw-close-dialog'
      : showQueue
        ? '.queue-dialog'
        : showShortcuts
          ? '.nr-shortcuts-dialog'
          : hasUpdaterDialog
            ? '.nr-update-dialog'
            : hasPickerTrack
              ? '.nr-picker-dialog'
              : hasQr
                ? '.qr-dialog'
                : qqWebOpen
                  ? '.qq-auth-dialog'
                  : weekly ? '.nr-weekly-dialog' : moments ? '.nr-moments' : null;
    if (!selector) return;
    const previous = document.activeElement;
    const box = document.querySelector(selector);
    const focusable = () =>
      Array.from(
        box?.querySelectorAll(
          'button:not([disabled]),input:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'
        ) || []
      ).filter(item => !item.closest('[hidden]'));
    (box?.querySelector('[data-close-cancel]:not([disabled])') || focusable()[0])?.focus();
    const trap = e => {
      if (e.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    box?.addEventListener('keydown', trap);
    return () => {
      box?.removeEventListener('keydown', trap);
      if (previous?.isConnected) {
        previous.focus();
        if (previous.closest('.nr-personal') && document.activeElement !== previous) {
          document.querySelector('.lw-side-toggle')?.focus();
        }
      }
    };
  }, [
    hasCloseDialog,
    showQueue,
    showShortcuts,
    hasUpdaterDialog,
    hasPickerTrack,
    hasQr,
    qqWebOpen,
    moments,
    weekly,
  ]);

  // 全局键盘快捷键（保留原优先级与顺序）
  const onKey = useEffectEvent(e => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape') {
      if (closeDialog) {
        setCloseDialog(null);
        e.preventDefault();
      } else if (confirmClear) {
        setConfirmClear(false);
        e.preventDefault();
      } else if (showQueue) {
        setShowQueue(false);
        e.preventDefault();
      } else if (showShortcuts) {
        setShowShortcuts(false);
        e.preventDefault();
      } else if (showUpdaterDialog) {
        setShowUpdaterDialog(false);
        e.preventDefault();
      } else if (pickerTrack) {
        setPickerTrack(null);
        setPickerError('');
        e.preventDefault();
      } else if (qr) {
        closeQr();
        e.preventDefault();
      } else if (qqWebOpen) {
        void cancelQqWeb();
        e.preventDefault();
      } else if (weekly) {
        setWeekly(false);
        e.preventDefault();
      } else if (moments) {
        setMoments(null);
        e.preventDefault();
      } else if (confirmRecent) {
        setConfirmRecent(false);
        e.preventDefault();
      } else if (searchFocus !== 'off') {
        closeSearchFocus();
        searchInput.current?.blur?.();
        e.preventDefault();
      } else if (showNowDetails && view === 'library') {
        setShowNowDetails(false);
        e.preventDefault();
      } else if (view === 'library' && (renamingCustomPlaylist || confirmDeleteCustom)) {
        setRenamingCustomPlaylist(false);
        setConfirmDeleteCustom(false);
        e.preventDefault();
      } else if (batch && view === 'library') {
        exitBatchSelection();
        e.preventDefault();
      } else if (view === 'stage' || view === 'settings') {
        setView('library');
        e.preventDefault();
      }
      return;
    }
    if (moments || weekly) return;
    const target = e.target;
    const editable = !!(
      target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])') ||
      target?.isContentEditable
    );
    if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      if (view !== 'library') {
        setView('library');
        setTimeout(() => searchInput.current?.focus(), 0);
      } else searchInput.current?.focus();
      return;
    }
    if (editable || e.altKey || e.metaKey) return;
    if (!e.ctrlKey && e.code === 'Space') {
      if (target?.closest?.(
        '.nr-batch-start, .nr-batch-toolbar button, .nr-current-trigger, .nr-personal button, ' +
        '.nr-action-trigger, .nr-action-menu button, .nr-stage-act-btn, .nr-mini-popover button, ' +
        '.nr-tempo-btn, .nr-volume button, .nr-queue-sources button, .nr-custom-heading button'
      )) return;
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      if (
        showQueue ||
        showShortcuts ||
        showUpdaterDialog ||
        pickerTrack ||
        qr ||
        qqWebOpen ||
        confirmRecent ||
        closeDialog
      )
        return;
      e.preventDefault();
      togglePlayback();
      return;
    }
    if (!e.ctrlKey) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      skipTrack(e.key === 'ArrowRight' ? 1 : -1);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      adjustVolume(e.key === 'ArrowUp' ? 0.05 : -0.05);
    }
  });
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const onScroll = e => {
      const t = e.target;
      if (!t?.matches) return;
      if (!t.matches('.lists,.queue-list,.lyric-lines,.lw-card-grid')) return;
      const next = t.scrollTop > 4;
      if (t.dataset.scrolled !== String(next)) t.dataset.scrolled = String(next);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, []);

  const messageRole = /失败|无法|不可用|超时|过期|未获取|请先登录|只能修改|权限/.test(message)
    ? 'alert'
    : 'status';
  const noSearchResults =
    ws.trackOrigin === 'search' &&
    !ws.searching &&
    ['没有找到歌曲', '本页没有找到歌曲', '没有找到专辑', '没有找到歌手', '没有找到歌单'].includes(
      message
    );
  const neteaseSignedIn = !!(
    workspaces.netease.profile?.userId && !workspaces.netease.identityUnknown
  );
  const neteaseLists = workspaces.netease.lists;
  const neteaseUser = workspaces.netease.profile?.userId;
  const ownedPlaylists = useMemo(
    () => neteaseLists.filter(list => isOwnedPlaylist(list, neteaseUser)),
    [neteaseLists, neteaseUser]
  );
  const canRemoveFromPlaylist =
    activeProvider === 'netease' &&
    capabilities.netease.editPlaylistTracks &&
    ws.trackOrigin === 'playlist' &&
    isOwnedPlaylist(ws.qqPlaylist, profile?.userId);
  const neteaseMaxPage =
    ws.searchTotal != null ? Math.min(26, Math.max(1, Math.ceil(ws.searchTotal / 40))) : null;
  const showNeteasePagination =
    activeProvider === 'netease' &&
    capabilities.netease.searchPagination &&
    ws.trackOrigin === 'search' &&
    ws.page > 0 &&
    !ws.searching &&
    ((neteaseMaxPage != null && neteaseMaxPage > 1) ||
      ws.page > 1 ||
      (ws.searchType === 1 ? songs.length >= 40 : (ws.searchItems?.length || 0) >= 40));

  const playlistTotal =
    activeProvider === 'netease' && ws.trackOrigin === 'playlist' &&
    (ws.playlistMeta?.hasMore || ws.qqTrackPage > 1)
      ? ws.playlistMeta?.total
      : null;
  const libraryRef = useRef(null);
  const discoverHome = !aggregate.results && !activeCustomPlaylist && activeProvider !== 'local' && ws.trackOrigin === 'unknown' && !songs.length;
  const returnHome = () => {
    aggregate.close();
    if (libraryRef.current) libraryRef.current.scrollTop = 0;
    if (discoverHome) return;
    const id = activeProvider;
    browse.current[id].next();
    recommendation.current.next();
    exitBatchSelection();
    setActiveCustomPlaylistId(null);
    setRenamingCustomPlaylist(false);
    setConfirmDeleteCustom(false);
    closeSearchFocus();
    // Reset only browsing state. Playback and account data share this workspace.
    update(id, {
      query: '', title: '发现音乐', message: '搜索歌曲，开始聆听',
      trackOrigin: 'unknown', songs: [], recommendLists: null, recommendationKind: null,
      searching: false, pendingSearchType: null, searchQuery: '', searchType: 1,
      searchItems: [], searchTotal: null, page: 0,
      qqPlaylist: null, qqTrackPage: 0, qqHasMore: null, playlistMeta: null,
    });
  };
  const libraryCount = songs.length
    ? `当前页 ${songs.length} 首${playlistTotal != null ? ` · 共 ${playlistTotal} 首` : ''}`
    : '搜索与收藏';

  const isSearchLoading = ws.searching;
  const isListLoading =
    isSearchLoading ||
    ['正在加载歌单…', '正在加载…', '正在搜索…', '正在读取本地记录…'].includes(message) ||
    (activeProvider === 'local' && localBusy);

  const showListProgress = useDelayedProgress(isListLoading && activeProvider);
  const showSidebarProgress = useDelayedProgress(listStatus === '正在加载歌单…' && activeProvider);
  const fetchingSong = message === '正在获取歌曲…';
  const showSongProgress = useDelayedProgress(fetchingSong && activeProvider);
  const preparingMixed = rawCustomNotice.startsWith('正在准备播放「');
  const showMixedProgress = useDelayedProgress(preparingMixed && rawCustomNotice);
  const customPlaylistNotice = preparingMixed && !showMixedProgress ? '' : rawCustomNotice;
  const visibleMessage = fetchingSong && !showSongProgress ? '' : message;

  const isCardSearch = activeProvider === 'netease' && ws.trackOrigin === 'search' && ws.searchType !== 1;
  const hasResults = songs.length > 0 || (isCardSearch && ws.searchItems?.length > 0);
  const loadingCards = isListLoading && (isCardSearch
    ? (ws.searchType === 100 ? 'artist' : 'search')
    : ws.trackOrigin === 'recommendation' && ['resources', 'playlists'].includes(ws.recommendationKind)
      ? 'recommendation'
      : null);
  const hasSongHeader = !loadingCards && (songs.length > 0 || showListProgress);
  const songHint = batch
    ? '单击选择 · Shift + 单击选择连续歌曲'
    : !capabilities[activeProvider].resolvePlayback
      ? '搜索结果仅供浏览'
      : activeProvider === 'netease' ? null : '单击歌曲播放';
  const libraryPlaylist = !activeProvider.startsWith('plugin:') && ws.trackOrigin === 'playlist' &&
    (ws.playlistMeta || (isListLoading ? ws.qqPlaylist : null));
  const playlistCreator = typeof libraryPlaylist?.creator === 'string'
    ? libraryPlaylist.creator
    : libraryPlaylist?.creator?.nickname;
  const skeletonActions = 1 + (activeProvider === 'netease' && neteaseSignedIn
    ? Number(!!capabilities.netease.likeTrack)
    : 0);

  const playingQueue = mixedQueue || (song ? workspaces[song.provider]?.queue : ws.queue);
  const [queueSource, setQueueSource] = useState(null);
  const defaultQueueSource = view === 'stage' && song ? song.provider : activeProvider;
  const drawerSource = queueSource || defaultQueueSource;
  const replayMoment = async pin => {
    if (pendingPlay.current) return false;
    const target = momentTarget(pin, workRef.current, playingQueue);
    if (!target) return false;
    const { song: track, queue, startAt } = target;
    const a = audio.current;
    if (song?.provider === track.provider && song.id === track.id && (song.mediaMid || null) === (track.mediaMid || null) &&
        song.accountId === track.accountId && !restoredProgress && a?.getAttribute('src')) {
      if (trackQuality?.isTrial || startAt >= a.duration) return false;
      seekTo(startAt);
      if (a.paused) togglePlayback();
      return true;
    }
    return (await play(track, queue, { startAt })) === true;
  };
  const discover = capabilities[activeProvider]?.getRecommendations &&
    !(activeProvider === 'qqmusic' && platformFlavor.qqmusic === 'mock')
    ? recommendationCapabilities?.[activeProvider] : null;
  const stageFmProvider = fmStageProvider || (playingQueue?.type === 'fm' ? song?.provider : null);
  const waitingForStageFm = Boolean(fmStageProvider &&
    (song?.provider !== fmStageProvider || playingQueue?.type !== 'fm'));
  const fmError = workspaces[stageFmProvider]?.fmError || '';
  const canTrashFm = !!capabilities[song?.provider]?.trashFmTrack && playingQueue?.type === 'fm';
  const neteaseProfile = workspaces.netease.profile;
  const qqProfile = workspaces.qqmusic.profile;
  const customFilteredSongs = useMemo(() => {
    if (!activeCustomPlaylist) return [];
    const accounts = { netease: { profile: neteaseProfile }, qqmusic: { profile: qqProfile } };
    return filterCustomPlaylistTracks(activeCustomPlaylist.tracks, customPlaylistFilter)
      .map(track => hydrateCustomTrack(track, accounts));
  }, [activeCustomPlaylist, customPlaylistFilter, neteaseProfile, qqProfile]);
  const batchSongs = activeCustomPlaylist ? customFilteredSongs : songs;
  const selectedBatchSongs = batch ? batchSongs.filter(track => batch.keys.has(customTrackKey(track))) : [];
  const selectBatchTrack = (index, range) => {
    const anchor = range && batch.anchor
      ? batchSongs.findIndex(track => customTrackKey(track) === batch.anchor)
      : -1;
    const key = customTrackKey(batchSongs[index]);
    const keys = new Set(batch.keys);
    if (anchor !== -1) {
      for (const track of batchSongs.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)) {
        keys.add(customTrackKey(track));
      }
    } else if (keys.has(key)) {
      keys.delete(key);
    } else {
      keys.add(key);
    }
    setBatchSelection({ ...batch, keys, anchor: anchor === -1 ? key : batch.anchor });
  };
  const allBatchSongsSelected = batchSongs.length > 0 && selectedBatchSongs.length === batchSongs.length;
  const pluginLibrary = activeProvider.startsWith('plugin:') && !activeCustomPlaylist;
  const batchToolbar = !pluginLibrary && batchSongs.length > 0 && (
    batch ? (
      <div className="nr-batch-toolbar" role="group" aria-label="批量选择歌曲">
        <button
          type="button"
          className="nr-soft-btn"
          autoFocus
          onClick={() => setBatchSelection({
            ...batch,
            keys: new Set(allBatchSongsSelected ? [] : batchSongs.map(customTrackKey)),
            anchor: null,
          })}
        >
          {allBatchSongsSelected ? '取消全选' : '全选当前页'}
        </button>
        <span role="status">已选 {selectedBatchSongs.length} 首</span>
        <button
          type="button"
          className="nr-primary-btn"
          disabled={!selectedBatchSongs.length || pickerBusyId != null}
          onClick={() => openPlaylistPicker(selectedBatchSongs)}
        >
          加入歌单 ({selectedBatchSongs.length})
        </button>
        <button type="button" className="nr-soft-btn" onClick={exitBatchSelection}>完成</button>
      </div>
    ) : (
      <button
        type="button"
        className="nr-soft-btn nr-batch-start"
        onClick={() => setBatchSelection({ scope: batchScope, keys: new Set(), anchor: null })}
      >
        批量选择
      </button>
    )
  );
  const finishBatch = () => setBatchSelection(current => current === batch ? null : current);
  const customSourceCounts = activeCustomPlaylist
    ? summarizeCustomPlaylistSources(activeCustomPlaylist.tracks)
    : null;
  const playCustomTrack = (track, list = customFilteredSongs) => {
    if (!activeCustomPlaylist || !list.length) return;
    const idx = list.findIndex(t => t.provider === track.provider && t.id === track.id);
    if (idx < 0) return;
    void play(
      list[idx],
      {
        type: 'custom',
        source: 'custom-playlist',
        playlistId: activeCustomPlaylist.id,
        playlistName: activeCustomPlaylist.name,
        tracks: list,
        index: idx,
      },
      { autoOpenStage: true }
    );
  };

  const interlude = mixedQueue?.type === 'interlude' ? mixedQueue : null;
  const onInsert = song && playingQueue && playingQueue.type !== 'fm' && playingQueue.source !== 'fm' &&
    !stopPlan && !interlude && !trackQuality?.isTrial && sleepMode === 'off' ? insertTrack : null;
  const sleepLabel =
    sleepMode === 'off' ? '' : sleepMode === 'track' ? '播完本首' : `${sleepMode}分`;


  return (
    <div
      ref={appRef}
      className="app"
      onContextMenu={event => {
        // Keep WebView editing menus without interfering with child context actions.
        const target = event.target;
        const textControl = target?.isContentEditable || target?.matches?.(
          'textarea:not(:disabled), input:not(:disabled):is(:not([type]), [type="text"], [type="search"], [type="url"], [type="email"], [type="tel"], [type="password"], [type="number"])'
        );
        if (!textControl && !event.defaultPrevented) event.preventDefault();
      }}
      data-skin="night-radio"
      data-theme={themePrefs.theme}
      data-ambient={themePrefs.ambient}
      data-home={discoverHome && view === 'library' ? 'true' : undefined}
      data-view={view}
      data-library-visible={libraryVisible}
      data-stage-visible={view === 'stage' || keepStage}
      data-search-focus={searchFocus}
      data-details={showNowDetails ? 'open' : 'closed'}
      data-playing={playing ? 'true' : 'false'}
      style={{ '--lw-accent': accentFor(song) }}
    >
      <div className="nr-ambient-layer" aria-hidden="true">
        <span className="nr-ambient-grid" />
        <div className="nr-ambient-orbs">
          <span className="nr-orb is-tide" />
          <span className="nr-orb is-warm" />
          <span className="nr-orb is-cool" />
        </div>
      </div>
      <div
        className="nr-search-scrim"
        data-open={searchFocus !== 'off' ? 'true' : 'false'}
        aria-hidden="true"
        onMouseDown={e => {
          e.preventDefault();
          closeSearchFocus();
          searchInput.current?.blur?.();
        }}
      />
      <AppHeader
        capabilities={capabilities}
        platformFlavor={platformFlavor}
        canLocalLibrary={canLocalLibrary}
        hasCustomPlaylist={!!activeCustomPlaylist}
        isListLoading={isListLoading}
        view={view}
        libraryVisible={libraryVisible}
        setView={setView}
        activeProvider={activeProvider}
        switchProvider={switchProvider}
        homeTheme={discoverHome ? themePrefs.theme : null}
        songs={songs}
        recommendLists={recommendLists}
        search={submitSearch}
        searchInput={searchInput}
        query={searchQuery}
        setQuery={changeQuery}
        aggregate={aggregate.enabled}
        resultsVisible={!!aggregate.results}
        toggleAggregate={toggleAggregate}
        isSearchFocused={searchFocus === 'top'}
        onFocusSearch={openSearchFocus}
        onCloseSearch={closeSearchFocus}
        suggestItems={suggestItems}
        suggestLoading={suggestLoading}
        suggestActiveIndex={suggestActiveIndex}
        setSuggestActiveIndex={setSuggestActiveIndex}
        onSelectSuggestion={selectSuggestion}
        onSearchCompositionStart={onSearchCompositionStart}
        onSearchCompositionEnd={onSearchCompositionEnd}
        searchHistory={history}
        onClearHistory={clearHistory}
        profile={profile}
        identityUnknown={identityUnknown}
        qqIssue={ws.qqIssue}
        accountBusy={accountBusy}
        restore={restore}
        login={login}
        logout={() => {
          exitBatchSelection();
          return logout();
        }}
        updateAttention={updateAttention}
        updateHint={updateSummary?.hint || ''}
      />

      <LibraryBar
        onMoments={() => openMoments()}
        onWeekly={() => setWeekly(true)}
        inert={view !== 'library' || searchFocus !== 'off'}
        platformFlavor={platformFlavor}
        sideExpanded={sideExpanded}
        setSideExpanded={setSideExpanded}
        activeProvider={activeProvider}
        profile={profile}
        identityUnknown={identityUnknown}
        openFm={(...args) => { aggregate.close(); return openFm(...args); }}
        openRecent={(...args) => { aggregate.close(); return openRecent(...args); }}
        returnHome={returnHome}
        recommendationCapabilities={discover}
        lists={ws.qqIssue && identityUnknown ? [] : lists}
        openList={(...args) => { aggregate.close(); return openList(...args); }}
        listStatus={listStatus === '正在加载歌单…' && !showSidebarProgress ? '' : listStatus}
        ws={ws}
        isFmPlaying={Boolean(
          song?.provider === activeProvider &&
            playingQueue?.type === 'fm' &&
            !restoredProgress &&
            (playing || buffering)
        )}
        onMore={() =>
          loadLists('qqmusic', account.current.qqmusic.current(), ws.listPage + 1, true)
        }
        localFolders={localFolders}
        localActiveFolderId={localActiveFolderId}
        localTotal={localTotal}
        localBusy={localBusy}
        localUnavailableIds={localUnavailableIds}
        onSelectLocalFolder={selectLocalFolder}
        onPickLocalFolder={pickLocalFolder}
        onRemoveLocalFolder={removeLocalFolder}
        onScanLocalLibrary={scanLocalLibrary}
        customPlaylists={customPlaylists}
        activeCustomPlaylistId={activeCustomPlaylistId}
        onOpenCustomPlaylist={id => {
          aggregate.close();
          cancelPlaylistFill();
          handleOpenCustomPlaylist(id);
        }}
        onCreateCustomPlaylist={name => {
          const result = handleCreateCustomPlaylist(name);
          if (!result.error) { aggregate.close(); cancelPlaylistFill(); }
          return result;
        }}
      />

      <main ref={libraryRef} className="lw-library" inert={view !== 'library'}>
        <div className="workspace">
          <NowPanel
            platformFlavor={platformFlavor}
            song={song}
            playing={playing}
            buffering={buffering}
            activeProvider={activeProvider}
            ws={ws}
            mixedQueue={mixedQueue}
            lyrics={lyrics}
            lyricIndexStore={showNowDetails ? lyricIndexStore : null}
            lyricStatus={lyricStatus}
            showLyrics={view === 'stage'}
            setShowLyrics={next => setView(next ? 'stage' : 'library')}
            setShowNowDetails={setShowNowDetails}
            setView={setView}
            setShowQueue={setShowQueue}
            setConfirmClear={setConfirmClear}
            qqDiagnosticEnabled={qqDiagnosticEnabled}
            qqDiagnostic={qqDiagnostic}
            toggleQqDiagnostic={toggleQqDiagnostic}
          />

          <section className="lw-library-content">
            {view === 'library' && (
              <>
                <PlaylistStorageNotice notice={customPlaylistStorage} />
                {activeProvider === 'local' && ws.storageStatus && (
                  <InlineNotice>{ws.storageStatus}</InlineNotice>
                )}
              </>
            )}
            {aggregate.results ? (
              <AggregateResults results={aggregate.results} retry={aggregate.retry}
                song={song} selectedTrack={selectedTrack} setSelectedTrack={setSelectedTrack}
                playing={playing} buffering={buffering} play={play} />
            ) : activeCustomPlaylist ? (
              <>
                <div className="section-label">
                  <span>本机跨源歌单</span>
                  <span>
                    {`共 ${activeCustomPlaylist.tracks.length} 首 · 网易云 ${customSourceCounts.netease} · QQ ${customSourceCounts.qqmusic} · 本地 ${customSourceCounts.local}`}
                  </span>
                </div>

                {customPlaylistNotice && (
                  <InlineNotice
                    tone={/失败|无法|请先|不支持|重名|已存在|未改动/.test(customPlaylistNotice) ? 'err' : 'ok'}
                    role={/失败|无法|请先|不支持|重名|已存在|未改动/.test(customPlaylistNotice) ? 'alert' : 'status'}
                  >
                    {customPlaylistNotice}
                  </InlineNotice>
                )}

                <div className="heading nr-custom-heading">
                  <h1 title={activeCustomPlaylist.name}>{activeCustomPlaylist.name}</h1>
                  {batch ? batchToolbar : confirmDeleteCustom ? (
                    <div className="nr-confirm-actions">
                      <button type="button" className="nr-danger-btn"
                        onClick={() => handleDeleteCustomPlaylist(activeCustomPlaylist.id)}>确认删除</button>
                      <button type="button" autoFocus className="nr-soft-btn"
                        onClick={() => setConfirmDeleteCustom(false)}>取消</button>
                    </div>
                  ) : !renamingCustomPlaylist && (
                    <>
                      {customFilteredSongs.length > 0 && (
                        <button type="button" className="primary"
                          aria-label={customPlaylistFilter.trim() ? '播放筛选结果' : '播放本机歌单第一首'}
                          onClick={() => playCustomTrack(customFilteredSongs[0], customFilteredSongs)}>
                          <Icon name="play" className="nr-icon is-sm" />
                          <span>{customPlaylistFilter.trim() ? '播放筛选结果' : '播放全部'}</span>
                        </button>
                      )}
                      <input type="search" className="nr-custom-filter-input" value={customPlaylistFilter}
                        placeholder="筛选歌名、歌手、来源" aria-label="筛选本机歌单曲目"
                        onChange={e => setCustomPlaylistFilter(e.target.value)} />
                      <ActionMenu className="nr-soft-btn" label="本机歌单更多操作" trigger="更多">
                        {batchToolbar}
                        <button type="button" onClick={() => {
                          setRenamingCustomPlaylist(true);
                          setRenameCustomDraft(activeCustomPlaylist.name);
                        }}>重命名</button>
                        <button type="button" className="is-danger"
                          onClick={() => setConfirmDeleteCustom(true)}>删除歌单</button>
                      </ActionMenu>
                    </>
                  )}
                </div>

                {renamingCustomPlaylist && (
                  <form
                    className="nr-custom-rename-form"
                    onSubmit={e => {
                      e.preventDefault();
                      handleRenameCustomPlaylist(renameCustomDraft);
                    }}
                  >
                    <input
                      type="text"
                      className="nr-custom-side-input"
                      maxLength={40}
                      value={renameCustomDraft}
                      autoFocus
                      aria-label="新歌单名称"
                      onChange={e => setRenameCustomDraft(e.target.value)}
                    />
                    <button type="submit" className="nr-primary-btn nr-custom-side-submit">
                      保存名称
                    </button>
                    <button
                      type="button"
                      className="nr-soft-btn"
                      onClick={() => setRenamingCustomPlaylist(false)}
                    >
                      取消
                    </button>
                  </form>
                )}

                {customFilteredSongs.length > 0 ? (
                  <SongList
                    songs={customFilteredSongs}
                    batchKeys={batch?.keys}
                    onSelectBatchTrack={selectBatchTrack}
                    ws={ws}
                    activeProvider={activeProvider}
                    song={song}
                    selectedTrack={selectedTrack}
                    playing={playing}
                    buffering={buffering}
                    play={t => playCustomTrack(t, customFilteredSongs)}
                    onInsert={onInsert}
                    setSelectedTrack={setSelectedTrack}
                    neteaseSignedIn={neteaseSignedIn}
                    canLike={false}
                    canCollect={false}
                    canCollectCustom={true}
                    canRemoveFromPlaylist={false}
                    playlistName={activeCustomPlaylist.name}
                    canRemoveCustom={true}
                    showSourceTag={true}
                    likedIds={likedIds}
                    likedBusyIds={likedBusyIds}
                    removingTrackKey={removingTrackKey}
                    onToggleLike={toggleLike}
                    onOpenPlaylistPicker={openPlaylistPicker}
                    onRemoveFromCustom={t => handleRemoveTrackFromCustom(activeCustomPlaylist.id, t)}
                  />
                ) : (
                  <div className="empty">
                    <h2>{activeCustomPlaylist.tracks.length ? '没有匹配的歌曲' : '歌单还是空的'}</h2>
                    <p>
                      {activeCustomPlaylist.tracks.length
                        ? '换个关键词或清空筛选条件试试。'
                        : '在歌曲右侧选择「收藏到歌单」，可混合添加三个来源的歌曲。'}
                    </p>
                  </div>
                )}
              </>
            ) : discoverHome ? (
              <DiscoverHome
                key={[activeProvider, profile?.userId, identityUnknown, identity.current[activeProvider].current(), recommendation.current.current()].join(':')}
                createLoader={createHomeLoader}
                discover={profile?.userId && !identityUnknown ? discover : null}
                ws={ws}
                provider={activeProvider}
                mock={platformFlavor.qqmusic === 'mock'}
                message={visibleMessage}
                messageRole={messageRole}
                resumeSong={restoredProgress && song?.provider === activeProvider &&
                  String(song.accountId) === String(profile?.userId) ? song : null}
                resumePosition={restoredProgress?.position}
                onResume={togglePlayback}
                openList={openList}
                play={play}
              />
            ) : (
              <>
                {!discoverHome && <div className="section-label">
                  <span>音乐库</span>
                  <span className="nr-library-count" role="status">
                    {showListProgress ? (message?.startsWith('正在') ? message : '正在加载曲目…')
                      : isListLoading && !songs.length ? '' : libraryCount}
                  </span>
                </div>}

                {hasResults && visibleMessage && !isListLoading && !['搜索歌曲，开始聆听', '歌单为空'].includes(message) && (
                  <InlineNotice tone={messageRole === 'alert' ? 'err' : 'ok'} role={messageRole}>
                    {message}
                  </InlineNotice>
                )}

                <div className={discoverHome ? "heading nr-discover-heading" : "heading nr-library-heading"}>
                  <div className="nr-library-heading-title">
                    <h1 title={title}>{title}</h1>
                    {hasSongHeader && songHint && <p>{songHint}</p>}
                  </div>

                  {libraryPlaylist && (
                    <div className="playlist-meta">
                      <PlaylistCover
                        className="playlist-detail-cover"
                        url={libraryPlaylist.coverImgUrl}
                      />
                      <span>
                        {playlistCreator ? `创建者：${playlistCreator}` : '创建者未知'}
                        {playlistTotal == null && ` · ${libraryPlaylist.total ?? libraryPlaylist.trackCount ?? '未知'} 首`}
                      </span>
                    </div>
                  )}

                  <div className="nr-list-heading-actions">
                    {recommendLists === null && !isSearchLoading &&
                      (ws.trackOrigin !== 'search' || ws.searchType === 1) && batchToolbar}
                    {showListProgress && !songs.length && !loadingCards && (
                      <span className="nr-soft-btn nr-batch-start nr-loading-action" aria-hidden="true">
                        批量选择
                      </span>
                    )}
                    {!batch && hasSongHeader && capabilities[activeProvider].resolvePlayback && (
                      songs.length > 0 ? (
                        <button type="button" className="primary" aria-label="从本页首曲播放"
                          onClick={() => play(songs[0], undefined, { autoOpenStage: true })}>
                          <Icon name="play" className="nr-icon is-sm" /> <span>从本页首曲播放</span>
                        </button>
                      ) : (
                        <span className="primary nr-loading-action" aria-hidden="true">
                          <Icon name="play" className="nr-icon is-sm" /> <span>从本页首曲播放</span>
                        </span>
                      )
                    )}
                  </div>
                </div>

            {activeProvider === 'netease' && ws.trackOrigin === 'recent' && (
              <div className="recent-controls">
                <button
                  type="button"
                  className="nr-soft-btn"
                  hidden={confirmRecent}
                  onClick={() => setConfirmRecent(true)}
                >
                  清空本地记录
                </button>
                {confirmRecent && (
                  <div className="overlay">
                    <div
                      className="dialog lw-recent-confirm"
                      role="alertdialog"
                      aria-modal="true"
                      aria-labelledby="recent-confirm-title"
                    >
                      <h2 id="recent-confirm-title">清空本地最近播放？</h2>
                      <p>此操作仅清除本机记录。</p>
                      <div className="nr-confirm-actions">
                        <button type="button" className="nr-danger-btn" onClick={clearRecent}>
                          确认清空
                        </button>
                        <button
                          type="button"
                          className="nr-soft-btn"
                          data-cancel=""
                          onClick={() => setConfirmRecent(false)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {activeProvider === 'netease' &&
              capabilities.netease.searchCategories &&
              ws.trackOrigin === 'search' && (
                <SearchCategoryBar
                  searchType={ws.searchType}
                  disabled={ws.searching}
                  onSelectType={typeId => {
                    if (typeId !== ws.searchType && ws.searchQuery) {
                      search(null, 1, ws.searchQuery, typeId);
                    }
                  }}
                />
              )}

            {loadingCards ? (
              showListProgress && <BrowseCardsSkeleton kind={loadingCards} />
            ) : recommendLists !== null ? (
              <div className="recommend-lists">
                {recommendLists.map(l => (
                  <button
                    key={l.id}
                    type="button"
                    className="playlist nr-rec-card"
                    onClick={() => openList(l)}
                  >
                    <span className="lw-card-cover">
                      <PlaylistCover className="nr-rec-cover" url={l.picUrl || l.coverImgUrl} />
                    </span>
                    <span className="nr-rec-title">{l.name}</span>
                  </button>
                ))}
                {visibleMessage && !isListLoading && (
                  <InlineNotice tone={messageRole === 'alert' ? 'err' : 'ok'} role={messageRole}>
                    {visibleMessage}
                  </InlineNotice>
                )}
              </div>
            ) : activeProvider === 'netease' &&
              ws.trackOrigin === 'search' &&
              ws.searchType !== 1 &&
              ws.searchItems?.length ? (
              <SearchCategoryResults
                searchType={ws.searchType}
                items={ws.searchItems}
                onOpenPlaylist={list => openList(list)}
                onSearchKeyword={term => search(null, 1, term, 1)}
              />
            ) : songs.length ? (
              <SongList
                songs={songs}
                batchKeys={batch?.keys}
                onSelectBatchTrack={selectBatchTrack}
                ws={ws}
                activeProvider={activeProvider}
                song={song}
                selectedTrack={selectedTrack}
                playing={playing}
                buffering={buffering}
                play={s => play(s, undefined, { autoOpenStage: true })}
                onInsert={pluginLibrary ? null : onInsert}
                setSelectedTrack={setSelectedTrack}
                neteaseSignedIn={neteaseSignedIn}
                canLike={!!capabilities.netease.likeTrack}
                canCollect={!!capabilities.netease.editPlaylistTracks && ownedPlaylists.length > 0}
                canCollectCustom={!pluginLibrary}
                canRemoveFromPlaylist={canRemoveFromPlaylist}
                likedIds={likedIds}
                likedBusyIds={likedBusyIds}
                removingTrackKey={removingTrackKey}
                onToggleLike={toggleLike}
                onOpenPlaylistPicker={openPlaylistPicker}
                onRemoveFromPlaylist={removeTrackFromCurrentPlaylist}
              />
            ) : isListLoading ? (
              showListProgress && <TrackListSkeleton actionCount={skeletonActions} />
            ) : activeProvider === 'local' ? (
              <LocalEmptyState
                foldersCount={localFolders.length}
                hasQuery={Boolean(String(query || '').trim())}
                query={query}
                busy={localBusy}
                message={visibleMessage}
                messageRole={messageRole}
                onPickFolder={pickLocalFolder}
                onScan={scanLocalLibrary}
                onClearQuery={() => applyLocalView(localTracksRef.current, localActiveFolderRef.current, '')}
              />
            ) : (
              <EmptyState
                platformFlavor={platformFlavor}
                noSearchResults={noSearchResults}
                ws={ws}
                message={visibleMessage}
                messageRole={messageRole}
                activeProvider={activeProvider}
                search={submitSearch}
                searchInput={searchInput}
                query={searchQuery}
                setQuery={changeQuery}
                aggregate={aggregate.enabled}
                toggleAggregate={toggleAggregate}
                profile={profile}
                lists={ws.qqIssue && identityUnknown ? [] : lists}
                resumeSong={discoverHome && restoredProgress && song?.provider === activeProvider ? song : null}
                resumePosition={restoredProgress?.position}
                onResume={togglePlayback}
                openList={openList}
                searchHistory={history}
                onClearHistory={clearHistory}
                isSearchFocused={searchFocus === 'empty'}
                onFocusSearch={openSearchFocus}
                onCloseSearch={closeSearchFocus}
                suggestItems={suggestItems}
                suggestLoading={suggestLoading}
                suggestActiveIndex={suggestActiveIndex}
                setSuggestActiveIndex={setSuggestActiveIndex}
                onSelectSuggestion={selectSuggestion}
                onSearchCompositionStart={onSearchCompositionStart}
                onSearchCompositionEnd={onSearchCompositionEnd}
              />
            )}

            {activeProvider === 'local' && localHasMore && (
              <div className="nr-local-more">
                <button
                  type="button"
                  className="nr-soft-btn"
                  disabled={localBusy}
                  onClick={loadMoreLocalTracks}
                >
                  {localBusy && showListProgress ? '加载中…' : `加载更多本地曲目（已加载 ${songs.length} / ${localTotal}）`}
                </button>
              </div>
            )}

            {activeProvider === 'netease' &&
              ws.trackOrigin === 'playlist' &&
              ws.qqPlaylist &&
              !songs.length &&
              message !== '正在加载歌单…' &&
              message !== '歌单为空' && (
                <button
                  type="button"
                  className="nr-soft-btn"
                  onClick={() => openList(ws.qqPlaylist, ws.qqTrackPage || 1)}
                >
                  重试歌单
                </button>
              )}

            {!pluginLibrary && ws.trackOrigin === 'playlist' && ws.qqPlaylist && ws.qqTrackPage > 0 && (
              <div className="pagination" aria-label="歌单歌曲分页">
                <button
                  type="button"
                  className="nr-soft-btn"
                  disabled={ws.qqTrackPage <= 1}
                  onClick={() => openList(ws.qqPlaylist, ws.qqTrackPage - 1)}
                >
                  歌单上一页
                </button>
                <span>第 {ws.qqTrackPage} 页</span>
                <button
                  type="button"
                  className="nr-soft-btn"
                  disabled={
                    ws.qqHasMore === false ||
                    ws.qqTrackPage >= (activeProvider === 'qqmusic' ? 100 : 10000)
                  }
                  onClick={() => openList(ws.qqPlaylist, ws.qqTrackPage + 1)}
                >
                  歌单下一页
                </button>
              </div>
            )}

            {showNeteasePagination && (
              <div className="pagination" aria-label="网易云搜索分页">
                <button
                  type="button"
                  className="nr-soft-btn"
                  disabled={ws.page <= 1 || ws.searching}
                  onClick={() => search(null, ws.page - 1, ws.searchQuery, ws.searchType)}
                >
                  上一页
                </button>
                <span>
                  {neteaseMaxPage != null ? `第 ${ws.page} / ${neteaseMaxPage} 页` : `第 ${ws.page} 页`}
                </span>
                <button
                  type="button"
                  className="nr-soft-btn"
                  disabled={
                    ws.searching ||
                    ws.page >= 26 ||
                    (neteaseMaxPage != null && ws.page >= neteaseMaxPage)
                  }
                  onClick={() => search(null, ws.page + 1, ws.searchQuery, ws.searchType)}
                >
                  下一页
                </button>
              </div>
            )}

            {activeProvider === 'qqmusic' && ws.page > 0 && (
              <div className="pagination" aria-label="搜索分页">
                <button
                  type="button"
                  className="nr-soft-btn"
                  disabled={ws.page <= 1 || ws.searching}
                  onClick={() => search(null, ws.page - 1)}
                >
                  上一页
                </button>
                <span>第 {ws.page} 页 · 总数未知</span>
                <button
                  type="button"
                  className="nr-soft-btn"
                  disabled={ws.page >= 1000 || ws.searching}
                  onClick={() => search(null, ws.page + 1)}
                >
                  请求下一页
                </button>
              </div>
            )}
              </>
            )}
          </section>
        </div>
      </main>

      {view === 'settings' && (
        <Suspense fallback={null}>
          <SettingsPage
          plugins={plugins}
          onPluginsChange={items => {
            aggregate.close();
            storePlugins(items);
            for (const p of sources) {
              if (items.includes(p)) continue;
              const id = providerId(p);
              for (const requests of [browse, identity, account]) requests.current[id]?.next();
              if (activeRef.current === id) {
                activeRef.current = 'netease';
                setActiveProvider('netease');
              }
              clearProviderSavedState(id);
              stopProviderPlayback(id);
              if (workRef.current[id]) {
                update(id, { ...makeWorkspace(), identityUnknown:false, profile:{userId:id} });
              }
            }
            setPlugins(items);
          }}
          activeSection={settingsSection}
          onSelectSection={setSettingsSection}
          themePrefs={themePrefs}
          onChangeTheme={handleChangeTheme}
          onChangeAmbient={handleChangeAmbient}
          closeMode={closeMode}
          closeBusy={closeBusy}
          trayAvailable={trayAvailable}
          closeError={closeError}
          onChooseCloseMode={canChooseCloseBehavior ? handleChooseCloseMode : null}
          canAutostart={canAutostart}
          autostartEnabled={autostartEnabled}
          autostartBusy={autostartBusy}
          autostartError={autostartError}
          onToggleAutostart={handleToggleAutostart}
          customPlaylistCount={customPlaylists.length}
          customTrackCount={customTotalTracks}
          onExportCustomPlaylists={handleExportCustomPlaylists}
          onImportCustomPlaylists={handleImportCustomPlaylists}
          customImportStatus={customImportStatus}
          customPlaylistStorage={customPlaylistStorage}
          neteaseListening={neteaseListening}
          canSelectQuality={!!capabilities.netease.playbackQuality}
          neteaseQuality={neteaseQuality}
          onChangeQuality={changeNeteaseQuality}
          canSelectQqQuality={!!capabilities.qqmusic.playbackQuality}
          qqQuality={qqQuality}
          onChangeQqQuality={changeQqQuality}
          song={song}
          trackQuality={trackQuality}
          onReloadWithQuality={() => {
            if (song?.provider === 'netease' && playingQueue) {
              play(song, playingQueue, { refresh: true });
            }
          }}
          onReloadQqWithQuality={() => {
            if (song?.provider === 'qqmusic' && playingQueue) {
              play(song, playingQueue, { refresh: true });
            }
          }}
          audioPrefs={audioPrefs}
          onToggleSmoothFadeIn={handleToggleSmoothFadeIn}
          onToggleAutoOpenStage={handleToggleAutoOpenStage}
          audioOutputSupported={audioOutputSupported}
          audioOutputDevices={audioOutputDevices}
          audioOutputError={audioOutputError}
          onSelectOutputDevice={handleSelectOutputDevice}
          onRefreshOutputDevices={refreshAudioOutputDevices}
          canDesktopLyric={canDesktopLyric}
          desktopLyric={desktopLyric}
          desktopLyricBusy={desktopLyricBusy}
          desktopLyricError={desktopLyricError}
          onToggleDesktopLyric={toggleDesktopLyric}
          onToggleDesktopLyricLock={toggleDesktopLyricLock}
          onUpdateDesktopLyricStyle={updateDesktopLyricStyle}
          canGlobalShortcuts={canGlobalShortcuts}
          globalShortcuts={globalShortcuts}
          shortcutsBusy={shortcutsBusy}
          shortcutsError={shortcutsError}
          onToggleShortcutsEnabled={(nextEnabled, bindings) => {
            void updateGlobalShortcuts({ enabled: nextEnabled, bindings });
          }}
          onSaveShortcutBindings={bindings => {
            void updateGlobalShortcuts({ enabled: globalShortcuts.enabled, bindings });
          }}
          canAppUpdater={canAppUpdater}
          updateConfig={updateConfig}
          updateState={updateState}
          channelVersions={channelVersions}
          updateSummary={updateSummary}
          updaterBusy={updaterBusy}
          onCheckUpdate={() => {
            void runUpdateCheck({ silent: false });
          }}
          onRefreshChannelVersions={options => {
            void refreshChannelVersions(options);
          }}
          onDownloadUpdate={() => {
            void startUpdateDownload();
          }}
          onInstallUpdate={() => {
            void installDownloadedUpdate();
          }}
          onSkipUpdateVersion={version => {
            void handleSkipUpdateVersion(version);
          }}
          onChangeUpdateChannel={nextChannel => {
            void handleChangeUpdateChannel(nextChannel);
          }}
          onChangeUpdateSource={nextSource => {
            void handleChangeUpdateSource(nextSource);
          }}
          onSaveMirror={nextMirror => {
            void handleSaveCustomMirror(nextMirror);
          }}
          onToggleAutoCheck={nextAutoCheck => {
            void handleToggleAutoCheck(nextAutoCheck);
          }}
          onSwitchSourceAndRetry={nextSource => {
            void handleSwitchSourceAndRetry(nextSource);
          }}
          canFeedback={canFeedback}
          feedbackContext={{
            appVersion: updateConfig?.currentVersion || FALLBACK_APP_VERSION,
            activeProvider,
            neteaseQuality,
            qqQuality,
            theme: themePrefs?.theme || 'night-radio',
          }}
          onSubmitFeedback={payload => desktop.feedbackSubmit(payload)}
        />
        </Suspense>
      )}

      {(view === 'stage' || keepStage) && (
        <RadioStage
          onMoments={() => openMoments()}
          exiting={view !== 'stage'}
          entering={view === 'stage' && libraryVisible}
          song={waitingForStageFm ? null : song}
          activeProvider={activeProvider}
          playingQueue={waitingForStageFm ? null : playingQueue}
          lyricSlot={!waitingForStageFm &&
            <LyricPanel
              stage
              embedded
              transitioning={libraryVisible}
              lyrics={lyrics}
              songName={song?.name}
              audio={audio}
              indexStore={lyricIndexStore}
              status={lyricStatus}
              onSeek={at => seekTo(at, { commit: true })}
              onMoment={openMoments}
              canSaveMoment={canSaveLyricMoment()}
            />
          }
          play={play}
          trackQuality={trackQuality}
          neteaseSignedIn={neteaseSignedIn}
          canLike={!!capabilities.netease.likeTrack}
          canCollect={Boolean(song)}
          canTrashFm={canTrashFm}
          isLiked={song?.provider === 'netease' && likedIds.has(Number(song.id))}
          likeBusy={song?.provider === 'netease' && likedBusyIds.has(Number(song.id))}
          fmTrashBusy={fmTrashBusy}
          fmError={fmError}
          fmStageFocus={Boolean(fmStageProvider)}
          waitingFmProvider={waitingForStageFm ? fmStageProvider : null}
          onRetryFm={() => retryFm(stageFmProvider)}
          onToggleLike={() => toggleLike(song)}
          onOpenPlaylistPicker={() => openPlaylistPicker(song)}
          onTrashFm={trashCurrentFmTrack}
        />
      )}

      <div className="nr-dock-transition-surface" ref={surfaceRef} aria-hidden="true" />
      <FloatingDock
        stopPlan={stopPlan}
        cancelStop={() => stopAfter(null)}
        interlude={interlude}
        onReturn={() => returnFromInterlude()}
        skipNotice={skipNotice}
        view={view}
        song={song}
        playing={playing}
        buffering={buffering}
        pending={!!pendingPlay.current}
        activeProvider={activeProvider}
        audio={audio}
        lyrics={lyrics}
        restoredProgress={restoredProgress}
        onToggleStage={() => {
          setShowNowDetails(false);
          setView('stage');
        }}
        onSeekEnd={commitPendingSeek}
        onSeek={value => seekTo(value, { commit: false })}
        skipTrack={skipTrack}
        togglePlayback={togglePlayback}
        mode={stopPlan ? 'sequential' : mode}
        onCycleMode={cycleMode}
        muted={muted}
        volume={volume}
        onToggleMute={() => {
          stopSmoothFade({ restoreVolume: false });
          audio.current.muted = !audio.current.muted;
        }}
        onVolumeAdjust={adjustVolume}
        onVolumeChange={v => {
          stopSmoothFade({ restoreVolume: false });
          audio.current.volume = v;
        }}
        onVolumeCommit={() => scheduleSave(true)}
        onOpenQueue={() => {
          setQueueSource(defaultQueueSource);
          setShowQueue(true);
          setConfirmClear(false);
        }}
        playbackRate={playbackRate}
        onChangeRate={changePlaybackRate}
        sleepMode={sleepMode}
        sleepLabel={sleepLabel}
        onSelectSleep={selectSleepMode}
        canSelectQuality={!!capabilities.netease.playbackQuality}
        neteaseQuality={neteaseQuality}
        onChangeQuality={changeNeteaseQuality}
        canSelectQqQuality={!!capabilities.qqmusic.playbackQuality}
        qqQuality={qqQuality}
        onChangeQqQuality={changeQqQuality}
        onReloadWithQuality={() => {
          if ((song?.provider === 'netease' || song?.provider === 'qqmusic') && playingQueue) {
            play(song, playingQueue, { refresh: true });
          }
        }}
        playingQueue={playingQueue}
        queueCount={(mixedQueue || workspaces[defaultQueueSource].queue)?.tracks?.length || 0}
        trackQuality={trackQuality}
        neteaseSignedIn={neteaseSignedIn}
        canLike={!!capabilities.netease.likeTrack}
        canTrashFm={canTrashFm}
        isLiked={song?.provider === 'netease' && likedIds.has(Number(song.id))}
        likeBusy={song?.provider === 'netease' && likedBusyIds.has(Number(song.id))}
        fmTrashBusy={fmTrashBusy}
        onToggleLike={() => toggleLike(song)}
        onTrashFm={trashCurrentFmTrack}
        canDesktopLyric={canDesktopLyric}
        desktopLyricEnabled={desktopLyric.enabled}
        desktopLyricLocked={desktopLyric.locked}
        desktopLyricBusy={desktopLyricBusy}
        onToggleDesktopLyric={toggleDesktopLyric}
        onToggleDesktopLyricLock={toggleDesktopLyricLock}
      />

      {/* 全应用唯一 <audio> 实例，绝不因切换视图或平台重建 */}
      <audio
        ref={audio}
        onTimeUpdate={e => {
          const a = e.currentTarget;
          noteAudioProgress(a.currentTime);
          const provider = songRef.current?.provider;
          if (provider) scheduleSave(false, provider);
          if (!a.paused && !a.seeking) {
            listening.current.progress(a.currentTime, performance.now(), a.playbackRate);
          }
          syncLyric(a.currentTime);
        }}
        onLoadedMetadata={e => {
          syncLyric(e.currentTarget.currentTime);
        }}
        onPlay={e => {
          if (e.currentTarget.readyState < 3) setBuffering(true);
        }}
        onPlaying={e => {
          setBuffering(false);
          const a = e.currentTarget;
          noteAudioPlaying(a.currentTime);
          recordRecent();
          syncLyric(a.currentTime);
          if (!a.seeking) listening.current.resume(a.currentTime, performance.now(), a.playbackRate);
        }}
        onWaiting={e => {
          noteAudioStallEvent();
          setBuffering(true);
          sampleListening(e.currentTarget);
          listening.current.interrupt('buffering');
        }}
        onStalled={e => {
          if (e.currentTarget.readyState < 3) {
            noteAudioStallEvent();
            setBuffering(true);
            sampleListening(e.currentTarget);
            listening.current.interrupt('buffering');
          }
        }}
        onSeeking={() => {
          listening.current.interrupt('seek');
        }}
        onSeeked={e => {
          scheduleSave();
          const a = e.currentTarget;
          noteAudioSeeked(a.currentTime, !a.paused && a.readyState >= 3);
          syncLyric(a.currentTime);
          if (desktopLyricRef.current.enabled) triggerDesktopLyricSync();
          if (!a.paused && a.readyState >= 3) {
            listening.current.resume(a.currentTime, performance.now(), a.playbackRate);
          }
        }}
        onRateChange={e => {
          const a = e.currentTarget;
          listening.current.interrupt();
          if (!a.paused && !a.seeking && a.readyState >= 3) {
            listening.current.resume(a.currentTime, performance.now(), a.playbackRate);
          }
        }}
        onVolumeChange={e => {
          if (fadeActiveRef.current) return;
          const a = e.currentTarget;
          settings.current.volume = a.volume;
          settings.current.muted = a.muted;
          setVolume(a.volume);
          setMuted(a.muted);
          scheduleSave();
        }}
        onPause={e => {
          stopSmoothFade();
          setBuffering(false);
          scheduleSave(true);
          sampleListening(e.currentTarget);
          listening.current.interrupt('pause');
          setPlaying(false);
        }}
        onEnded={e => {
          stopSmoothFade();
          setBuffering(false);
          sampleListening(e.currentTarget);
          listening.current.settle(true);
          setPlaying(false);
          if (sleepRef.current.mode === 'track') {
            pauseForSleep();
            if (mixedQueueRef.current?.returnTo) void returnFromInterlude(true);
            sleepRef.current.mode = 'off';
            setSleepMode('off');
            const curProvider = songRef.current?.provider || activeRef.current;
            update(curProvider, { message: '本首已播完，睡眠定时已暂停播放' });
            scheduleSave(true);
            return;
          }
          if (pendingPlay.current || waitingForStageFm) return;
          const current = songRef.current;
          if (!current) return;
          const mq = mixedQueueRef.current;
          if (
            mq &&
            mq.tracks[mq.index]?.provider === current.provider &&
            mq.tracks[mq.index]?.id === current.id
          ) {
            if (!advanceQueue(mq, 1, true)) playWantedRef.current = false;
            return;
          }
          const queue = workRef.current[current.provider].queue;
          if (
            !queue ||
            queue.accountId !== current.accountId ||
            queue.tracks[queue.index]?.id !== current.id
          ) {
            playWantedRef.current = false;
            return;
          }
          if (!advanceQueue(queue, 1, true)) {
            playWantedRef.current = false;
            scheduleSave(true);
          }
        }}
        onError={e => {
          stopSmoothFade();
          listening.current.interrupt();
          if (handleAudioError(e.currentTarget)) return;
          setBuffering(false);
          setPlaying(false);
          const current = songRef.current;
          if (current) {
            if (mixedQueueRef.current) setCustomPlaylistNotice('音频加载失败，请重试或切下一首');
            else update(current.provider, { message: '音频加载失败，请重试' });
            if (current.provider === 'qqmusic') void refreshQqDiagnostic();
          }
        }}
      />

      {weekly && (
        <div className="overlay" onClick={() => setWeekly(false)}>
          <div className="dialog nr-weekly-dialog" role="dialog" aria-modal="true" aria-label="听歌周报"
            onClick={e => e.stopPropagation()}>
            <button type="button" className="nr-soft-btn" onClick={() => setWeekly(false)}>关闭周报</button>
            <WeeklyReport store={listeningDays} />
          </div>
        </div>
      )}

      <QueueDrawer
        stopPlan={stopPlan}
        stopAfter={stopAfter}
        onReturn={() => returnFromInterlude()}
        showQueue={showQueue}
        setShowQueue={setShowQueue}
        confirmClear={confirmClear}
        setConfirmClear={setConfirmClear}
        activeProvider={drawerSource}
        browsingProvider={activeProvider}
        onSourceChange={id => {
          setConfirmClear(false);
          setQueueSource(id);
        }}
        ws={workspaces[drawerSource]}
        mixedQueue={mixedQueue}
        song={song}
        pendingPlay={!!pendingPlay.current}
        selectedTrack={selectedTrack}
        setSelectedTrack={setSelectedTrack}
        play={play}
        editQueue={(index, clear) => editQueue(index, clear, drawerSource)}
        editMixedQueue={editMixedQueue}
        reorderQueue={(from, to) => reorderQueue(from, to, drawerSource)}
        reorderMixedQueue={reorderMixedQueue}
      />

      {moments && (
        <MomentsDialog draft={moments.draft} lyricSnapshot={moments.lyricSnapshot} workspaces={workspaces}
          onClose={() => setMoments(active => active === moments ? null : active)} onReplay={replayMoment} />
      )}
      {qqLoginNotice && <div className="nr-login-notice" role="status">{qqLoginNotice}</div>}
      <QqAuthDialog
        open={qqWebOpen}
        busy={workspaces.qqmusic.accountBusy}
        message={workspaces.qqmusic.message}
        onComplete={completeQqWeb}
        onCancel={cancelQqWeb}
      />

      <CloseBehaviorDialog
        closeDialog={closeDialog}
        closeBusy={closeBusy}
        trayAvailable={trayAvailable}
        closeError={closeError}
        onChoose={chooseClose}
        onCancel={() => setCloseDialog(null)}
      />

      <PlaylistPickerDialog
        track={pickerTrack}
        playlists={ownedPlaylists}
        customPlaylists={customPlaylists}
        canNeteaseCollect={
          neteaseSignedIn &&
          !!capabilities.netease.editPlaylistTracks &&
          ownedPlaylists.length > 0
        }
        busyId={pickerBusyId}
        error={pickerError}
        onSelect={async playlist => {
          const added = await addTrackToPlaylist(playlist);
          if (added && Array.isArray(pickerTrack)) {
            if (activeCustomPlaylistId) {
              setCustomPlaylistNotice(`已加入 ${added} 首到「${playlist.name}」`);
            }
            finishBatch();
          }
        }}
        onSelectCustom={(id, track) => {
          const result = handleAddTrackToCustom(id, track);
          if (result?.addedCount) finishBatch();
        }}
        onCreateAndSelectCustom={(name, track) => {
          const result = handleCreateAndAddCustom(name, track);
          if (result?.addedCount) finishBatch();
          return result;
        }}
        onClose={() => {
          setPickerTrack(null);
          setPickerError('');
        }}
      />

      <GlobalShortcutsDialog
        open={showShortcuts}
        status={globalShortcuts}
        busy={shortcutsBusy}
        error={shortcutsError}
        onToggleEnabled={(nextEnabled, bindings) => {
          void updateGlobalShortcuts({ enabled: nextEnabled, bindings });
        }}
        onSaveBindings={bindings => {
          void updateGlobalShortcuts({ enabled: globalShortcuts.enabled, bindings });
        }}
        onClose={() => {
          setShowShortcuts(false);
          setShortcutsError('');
        }}
      />

      <AppUpdateDialog
        open={Boolean(showUpdaterDialog)}
        config={updateConfig}
        state={updateState}
        busy={updaterBusy}
        onCheck={() => {
          void runUpdateCheck({ silent: false });
        }}
        onDownload={() => {
          void startUpdateDownload();
        }}
        onInstall={() => {
          void installDownloadedUpdate();
        }}
        onSkipVersion={version => {
          void handleSkipUpdateVersion(version);
        }}
        onOpenSettings={() => {
          setShowUpdaterDialog(false);
          setSettingsSection('updater');
          setView('settings');
        }}
        onSwitchSourceAndRetry={nextSource => {
          void handleSwitchSourceAndRetry(nextSource);
        }}
        onClose={() => setShowUpdaterDialog(false)}
      />

      <QrDialog qr={qr} onClose={closeQr} />
    </div>
  );
}

function AggregateResults({ results, retry, play, ...rowProps }) {
  const { groups, term } = results;
  const pending = groups.filter(g => g.request).length;
  return (
    <>
      <div className="heading">
        <h1>全部 · {term}</h1>
        <span role="status">{pending ? `正在搜索 · 剩余 ${pending} 个音源` : `已完成 · ${groups.length} 个音源`}</span>
      </div>
      {groups.map(({ id, name, request, error, tracks }) => (
        <section key={id} className="aggregate-group" aria-label={name}>
          <h2>{name}{tracks && ` · ${tracks.length} 首`}</h2>
          {request ? <p>搜索中…</p> : error ? (
            <p>{error} <button type="button" className="nr-soft-btn" onClick={() => retry(id)}>重试</button></p>
          ) : tracks.length ? (
            <SongList {...rowProps} activeProvider={id} songs={tracks}
              play={track => play(track, {
                source: 'search', provider: id, accountId: track.accountId,
                tracks, index: tracks.indexOf(track),
              }, { autoOpenStage: true })} />
          ) : <p>没有找到歌曲</p>}
        </section>
      ))}
    </>
  );
}
