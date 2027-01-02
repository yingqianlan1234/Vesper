import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  DEFAULT_UPDATER_CONFIG,
  buildUpdateSummary,
  hasUpdateBadge,
  normalizeUpdateChannel,
  parseSemver,
  shouldAutoPromptUpdate,
} from '../updater.js';

const IDLE_UPDATE = { phase: 'idle', info: null, progress: null, error: '', errorCode: '' };
const INITIAL_CHANNEL_VERSIONS = {
  loading: false,
  stableVersion: null,
  betaRawVersion: null,
  betaVersion: null,
  stableError: null,
  betaError: null,
  source: 'github',
};

export function useUpdater({ canAppUpdater, desktop, errorText, beforeInstall, onRequired, initialRequiredVersion }) {
  const [updateConfig, setUpdateConfig] = useState(() => ({
    ...DEFAULT_UPDATER_CONFIG, requiredVersion: initialRequiredVersion,
  }));
  const updateConfigRef = useRef(updateConfig);
  const [updateState, setUpdateState] = useState(IDLE_UPDATE);
  const updateStateRef = useRef(updateState);
  const [channelVersions, setChannelVersions] = useState(INITIAL_CHANNEL_VERSIONS);
  const channelVersionsSeqRef = useRef(0);
  const [showUpdaterDialog, setShowUpdaterDialog] = useState(false);
  const [updaterBusy, setUpdaterBusy] = useState(false);
  const announcedVersions = useRef(new Set());
  const activeCheckRef = useRef(null);
  const busyActionRef = useRef(null);
  const updateMountedRef = useRef(true);
  const beforeInstallRef = useRef(beforeInstall);
  beforeInstallRef.current = beforeInstall;
  const onRequiredRef = useRef(onRequired);
  onRequiredRef.current = onRequired;

  const commitUpdateConfig = (next, { fromCheck = false } = {}) => {
    const prev = updateConfigRef.current;
    const channel = next?.channel ? normalizeUpdateChannel(next.channel) : normalizeUpdateChannel(prev.channel);
    const prevSkipped = prev.skippedVersions && typeof prev.skippedVersions === 'object'
      ? prev.skippedVersions
      : { stable: prev.skippedVersion || null, beta: null };
    let skippedVersions = {
      stable: prevSkipped.stable || null,
      beta: prevSkipped.beta || null,
    };
    if (next?.skippedVersions && typeof next.skippedVersions === 'object') {
      skippedVersions = {
        stable: next.skippedVersions.stable || null,
        beta: next.skippedVersions.beta || null,
      };
    } else if (next && Object.hasOwn(next, 'skippedVersion')) {
      skippedVersions = {
        ...skippedVersions,
        [channel]: next.skippedVersion || null,
      };
    }
    const skippedVersion =
      next && Object.hasOwn(next, 'skippedVersion')
        ? next.skippedVersion || null
        : skippedVersions[channel] || null;
    const normalized = {
      ...DEFAULT_UPDATER_CONFIG,
      ...prev,
      ...(next && typeof next === 'object' ? next : {}),
      // A settings response can predate an in-flight check. Only a new check can lift a lock.
      requiredVersion: fromCheck ? next.requiredVersion : prev.requiredVersion || next?.requiredVersion,
      channel,
      source:
        next?.source === 'mirror'
          ? 'mirror'
          : next?.source === 'github'
            ? 'github'
            : prev.source,
      customMirror:
        typeof next?.customMirror === 'string'
          ? next.customMirror
          : prev.customMirror || '',
      skippedVersion,
      skippedVersions,
      autoCheck:
        next && Object.hasOwn(next, 'autoCheck')
          ? Boolean(next.autoCheck)
          : prev.autoCheck,
      pubkeyConfigured:
        next && Object.hasOwn(next, 'pubkeyConfigured')
          ? Boolean(next.pubkeyConfigured)
          : prev.pubkeyConfigured,
    };
    if (normalized.requiredVersion && !prev.requiredVersion) onRequiredRef.current?.();
    updateConfigRef.current = normalized;
    setUpdateConfig(normalized);
    return normalized;
  };

  const commitUpdateState = updater => {
    const next = typeof updater === 'function' ? updater(updateStateRef.current) : updater;
    updateStateRef.current = next;
    setUpdateState(next);
    return next;
  };

  const setBusyAction = action => {
    busyActionRef.current = action;
    if (updateMountedRef.current) setUpdaterBusy(Boolean(action));
  };

  const reportFailure = (e, action) => {
    if (!updateMountedRef.current) return;
    const prev = updateStateRef.current;
    // Saving preferences and failed installs leave the native package intact.
    const keepPackage = action === 'install' ||
      (action === 'preferences' && ['available', 'downloading', 'ready'].includes(prev.phase));
    commitUpdateState({
      ...(keepPackage ? prev : { ...IDLE_UPDATE, phase: 'error' }),
      error: errorText(e),
      errorCode: keepPackage ? action : e?.code || 'unknown',
    });
  };

  const refreshChannelVersions = async ({ sourceOverride, force = false } = {}) => {
    if (!canAppUpdater || typeof desktop?.updaterChannelVersions !== 'function') return null;
    const seq = ++channelVersionsSeqRef.current;
    setChannelVersions(prev => ({ ...prev, loading: true }));
    try {
      const options = {
        ...(sourceOverride ? { sourceOverride } : {}),
        ...(force ? { force: true } : {}),
      };
      const res = await desktop.updaterChannelVersions(options);
      if (!updateMountedRef.current || seq !== channelVersionsSeqRef.current) return null;
      const next = {
        loading: false,
        stableVersion: res?.stableVersion || null,
        betaRawVersion: res?.betaRawVersion || null,
        betaVersion: res?.betaVersion || res?.stableVersion || null,
        stableError: res?.stableError || null,
        betaError: res?.betaError || null,
        source: res?.source || sourceOverride || updateConfigRef.current.source,
      };
      setChannelVersions(next);
      return next;
    } catch (e) {
      if (!updateMountedRef.current || seq !== channelVersionsSeqRef.current) return null;
      const msg = errorText(e);
      setChannelVersions(prev => ({
        ...prev,
        loading: false,
        stableError: prev.stableError || msg,
        betaError: prev.betaError || msg,
      }));
      return null;
    }
  };

  const runUpdateCheck = async ({ silent = false, sourceOverride, channelOverride, policyOnly = false } = {}) => {
    const phase = updateStateRef.current.phase;
    if (!canAppUpdater || busyActionRef.current || activeCheckRef.current ||
        phase === 'downloading' || phase === 'ready') return null;

    const requestedChannel = channelOverride
      ? normalizeUpdateChannel(channelOverride)
      : normalizeUpdateChannel(updateConfigRef.current.channel);
    const checkOptions = {
      ...(policyOnly ? { policyOnly: true } : {}),
      ...(sourceOverride ? { sourceOverride } : {}),
      ...(channelOverride ? { channelOverride: requestedChannel } : {}),
    };

    // Rust clears pending at check start, so the old Download action is no longer valid.
    commitUpdateState({ ...IDLE_UPDATE, phase: 'checking' });
    try {
      activeCheckRef.current = desktop.updaterCheck(checkOptions);
      const res = await activeCheckRef.current;
      if (!updateMountedRef.current) return null;
      // Only the native verifier may change the floor. Keep it across retries and errors.
      if (res && Object.hasOwn(res, 'requiredVersion')) {
        commitUpdateConfig({ requiredVersion: res.requiredVersion }, { fromCheck: true });
      }
      if (busyActionRef.current === 'route') return null;
      if (normalizeUpdateChannel(updateConfigRef.current.channel) !== requestedChannel) return null;
      if (res?.status === 'optional') {
        commitUpdateState(IDLE_UPDATE);
        return res;
      }
      if (res?.status === 'required') {
        commitUpdateState({ ...IDLE_UPDATE, phase: 'error', errorCode: 'network',
          error: '当前线路未提供符合要求的正式版，请重试或切换线路。' });
        return res;
      }
      const available = res?.status === 'available' && res.version;
      const infoWithChannel = res ? { ...res, channel: res.channel || requestedChannel } : null;
      commitUpdateState({
        ...IDLE_UPDATE,
        phase: available ? 'available' : 'up-to-date',
        info: infoWithChannel,
        autoPrompt: !res?.requiredVersion && silent && shouldAutoPromptUpdate({ checkResult: infoWithChannel, config: updateConfigRef.current }),
      });
      return res;
    } catch (e) {
      if (!updateMountedRef.current || busyActionRef.current === 'route') return null;
      if (silent && phase === 'idle' && !updateConfigRef.current.requiredVersion) commitUpdateState(IDLE_UPDATE);
      else reportFailure(e);
      return null;
    } finally {
      activeCheckRef.current = null;
    }
  };

  const saveUpdateConfig = async (patch, { forceCheck = false } = {}) => {
    const phase = updateStateRef.current.phase;
    const channelChanged = 'channel' in patch;
    if (updateConfigRef.current.requiredVersion && (channelChanged || 'skippedVersion' in patch)) return null;
    const sourceChanged = 'source' in patch ||
      ('customMirror' in patch && updateConfigRef.current.source === 'mirror');
    const route = channelChanged || sourceChanged;
    if (!canAppUpdater || busyActionRef.current || (route && phase === 'downloading')) return null;
    setBusyAction(route ? 'route' : 'preferences');
    let saved;
    try {
      // The old check owns Rust's busy flag until IPC settles. Discard either outcome.
      if (route && activeCheckRef.current) await activeCheckRef.current.catch(() => {});
      if (!updateMountedRef.current) return null;
      const res = await desktop.updaterConfigSet(patch);
      if (!updateMountedRef.current) return null;
      saved = commitUpdateConfig(res);
    } catch (e) {
      reportFailure(e, 'preferences');
      return null;
    } finally {
      setBusyAction(null);
    }
    if (channelChanged || (route && phase === 'ready')) {
      commitUpdateState(IDLE_UPDATE);
      setShowUpdaterDialog(false);
    }
    if (sourceChanged) {
      void refreshChannelVersions({ sourceOverride: saved.source });
    }
    if (route && (forceCheck || phase === 'available' || phase === 'checking' || phase === 'ready')) {
      await runUpdateCheck(
        channelChanged
          ? { sourceOverride: saved.source, channelOverride: saved.channel }
          : { sourceOverride: saved.source }
      );
    } else if (route && (phase === 'up-to-date' || phase === 'error')) {
      commitUpdateState(IDLE_UPDATE);
    } else if (updateStateRef.current.errorCode === 'preferences') {
      commitUpdateState(prev => ({ ...prev, error: '', errorCode: '' }));
    }
    return saved;
  };

  const handleChangeUpdateChannel = (nextChannel, options) => {
    if (nextChannel !== 'stable' && nextChannel !== 'beta') return;
    if (nextChannel === normalizeUpdateChannel(updateConfigRef.current.channel)) return;
    return saveUpdateConfig({ channel: nextChannel }, { forceCheck: true, ...options });
  };

  const handleChangeUpdateSource = (source, options) => {
    if (source !== 'github' && source !== 'mirror') return;
    return saveUpdateConfig({ source }, options);
  };

  const handleSwitchSourceAndRetry = source => handleChangeUpdateSource(source, { forceCheck: true });
  const handleSaveCustomMirror = customMirror => saveUpdateConfig({ customMirror });
  const handleToggleAutoCheck = value => saveUpdateConfig({ autoCheck: Boolean(value) });

  const handleSkipUpdateVersion = async version => {
    if (!version) return;
    const saved = await saveUpdateConfig({ skippedVersion: version });
    if (saved) {
      if (
        updateStateRef.current.phase === 'available' &&
        updateStateRef.current.info?.version === version
      ) {
        commitUpdateState(IDLE_UPDATE);
      }
      setShowUpdaterDialog(false);
    }
  };

  // The beta feed can also offer the stable release. Only the target version
  // identifies a notice, even after a restart or a change of download source.
  useEffect(() => {
    if (!updateState.autoPrompt || updateState.phase !== 'available' || !updateConfig.autoCheck) return;
    const version = parseSemver(updateState.info.version).normalized;
    if (announcedVersions.current.has(version)) return;
    const announce = () => {
      if (document.visibilityState === 'hidden') return;
      document.removeEventListener('visibilitychange', announce);
      announcedVersions.current.add(version);
      try {
        const key = `vesper.updateNotice.v1:${version}`;
        if (window.localStorage.getItem(key) === '1') return;
        window.localStorage.setItem(key, '1');
      } catch {
        // Storage may be unavailable. Keep deduplication for this session.
      }
      setShowUpdaterDialog('auto');
    };
    if (document.visibilityState !== 'hidden') return announce();
    document.addEventListener('visibilitychange', announce);
    return () => document.removeEventListener('visibilitychange', announce);
  }, [updateConfig.autoCheck, updateState]);

  const startUpdateDownload = async () => {
    if (!canAppUpdater || busyActionRef.current || activeCheckRef.current ||
        updateStateRef.current.phase !== 'available') return;
    const targetVersion = updateStateRef.current.info?.version || '';
    commitUpdateState(prev => ({
      ...prev,
      phase: 'downloading',
      progress: { version: targetVersion, downloadedBytes: 0, totalBytes: null, percent: 0 },
      error: '',
      errorCode: '',
    }));
    try {
      const res = await desktop.updaterDownload();
      if (!updateMountedRef.current) return;
      commitUpdateState(prev => ({
        ...prev,
        phase: 'ready',
        progress: {
          version: res?.version || prev.info?.version || targetVersion,
          downloadedBytes: res?.totalBytes ?? prev.progress?.downloadedBytes ?? 0,
          totalBytes: res?.totalBytes ?? prev.progress?.totalBytes ?? null,
          percent: 100,
        },
        error: '',
        errorCode: '',
      }));
    } catch (e) {
      reportFailure(e);
    }
  };

  const installDownloadedUpdate = async () => {
    if (!canAppUpdater || busyActionRef.current || updateStateRef.current.phase !== 'ready') return;
    setBusyAction('install');
    try {
      await beforeInstallRef.current?.();
      await desktop.updaterInstall();
    } catch (e) {
      reportFailure(e, 'install');
    } finally {
      setBusyAction(null);
    }
  };

  const checkOnStartup = useEffectEvent(() => {
    const cfg = updateConfigRef.current;
    if ((cfg.autoCheck || cfg.policyCheck || cfg.requiredVersion) && updateStateRef.current.phase === 'idle') {
      void runUpdateCheck({ silent: true, policyOnly: !cfg.autoCheck });
    }
  });

  const refreshVersionsOnStartup = useEffectEvent(sourceOverride => {
    void refreshChannelVersions({ sourceOverride });
  });

  // 客户端更新：启动配置读取、延迟静默检查与下载进度监听
  useEffect(() => {
    if (!canAppUpdater) return undefined;
    updateMountedRef.current = true;
    let active = true;
    let checkTimer = null;
    let unlistenProgress = null;

    desktop
      .updaterConfigGet()
      .then(cfg => {
        if (!active || !cfg) return;
        const normalized = commitUpdateConfig(cfg);
        if (normalized.autoCheck) {
          refreshVersionsOnStartup(normalized.source);
        }
        if ((normalized.autoCheck || normalized.policyCheck || normalized.requiredVersion) && normalized.pubkeyConfigured) {
          const delayMs =
            typeof window !== 'undefined' && Number.isFinite(window.__VESPER_UPDATER_DELAY_MS__)
              ? Math.max(0, Number(window.__VESPER_UPDATER_DELAY_MS__))
              : 4000;
          checkTimer = setTimeout(() => {
            if (active) checkOnStartup();
          }, normalized.requiredVersion || !normalized.autoCheck ? 0 : delayMs);
        }
      })
      .catch(() => {});

    Promise.resolve()
      .then(async () => {
        const eventName = desktop?.events?.updateProgress || 'vesper:app-update-progress';
        const un = await listen(eventName, e => {
          if (!active || !e?.payload) return;
          const payload = e.payload;
          const current = updateStateRef.current;
          if (current.phase !== 'downloading' ||
              (payload.version && payload.version !== current.info?.version)) return;
          commitUpdateState(prev => ({
            ...prev,
            progress: {
              version: payload.version || prev.info?.version || '',
              downloadedBytes: Number(payload.downloadedBytes) || 0,
              totalBytes:
                payload.totalBytes != null
                  ? Number(payload.totalBytes)
                  : (prev.progress?.totalBytes ?? null),
              percent: payload.percent != null && Number.isFinite(Number(payload.percent))
                ? Number(payload.percent)
                : (prev.progress?.percent ?? 0),
            },
          }));
        });
        if (!active) un();
        else unlistenProgress = un;
      })
      .catch(() => {});

    return () => {
      active = false;
      updateMountedRef.current = false;
      if (checkTimer) clearTimeout(checkTimer);
      if (unlistenProgress) unlistenProgress();
    };
  }, [canAppUpdater, desktop]);

  const updateSummary = canAppUpdater ? buildUpdateSummary({ updateConfig, updateState }) : null;
  const updateAttention = canAppUpdater && hasUpdateBadge({ updateState, config: updateConfig });

  return {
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
  };
}
