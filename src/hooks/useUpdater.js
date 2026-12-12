import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  DEFAULT_UPDATER_CONFIG,
  buildUpdateSummary,
  hasUpdateBadge,
  shouldAutoPromptUpdate,
} from '../updater.js';

const IDLE_UPDATE = { phase: 'idle', info: null, progress: null, error: '', errorCode: '' };

export function useUpdater({ canAppUpdater, desktop, errorText, beforeInstall }) {
  const [updateConfig, setUpdateConfig] = useState(() => ({ ...DEFAULT_UPDATER_CONFIG }));
  const updateConfigRef = useRef(updateConfig);
  const [updateState, setUpdateState] = useState(IDLE_UPDATE);
  const updateStateRef = useRef(updateState);
  const [showUpdaterDialog, setShowUpdaterDialog] = useState(false);
  const [updaterBusy, setUpdaterBusy] = useState(false);
  const dismissedUpdateVersionsRef = useRef(new Set());
  const activeCheckRef = useRef(null);
  const busyActionRef = useRef(null);
  const updateMountedRef = useRef(true);
  const beforeInstallRef = useRef(beforeInstall);
  beforeInstallRef.current = beforeInstall;

  const commitUpdateConfig = next => {
    const normalized = {
      ...DEFAULT_UPDATER_CONFIG,
      ...updateConfigRef.current,
      ...(next && typeof next === 'object' ? next : {}),
      source:
        next?.source === 'mirror'
          ? 'mirror'
          : next?.source === 'github'
            ? 'github'
            : updateConfigRef.current.source,
      customMirror:
        typeof next?.customMirror === 'string'
          ? next.customMirror
          : updateConfigRef.current.customMirror || '',
      skippedVersion:
        next && Object.hasOwn(next, 'skippedVersion')
          ? next.skippedVersion || null
          : updateConfigRef.current.skippedVersion || null,
      autoCheck:
        next && Object.hasOwn(next, 'autoCheck')
          ? Boolean(next.autoCheck)
          : updateConfigRef.current.autoCheck,
      pubkeyConfigured:
        next && Object.hasOwn(next, 'pubkeyConfigured')
          ? Boolean(next.pubkeyConfigured)
          : updateConfigRef.current.pubkeyConfigured,
    };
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

  const runUpdateCheck = async ({ silent = false, sourceOverride } = {}) => {
    const phase = updateStateRef.current.phase;
    if (!canAppUpdater || busyActionRef.current || activeCheckRef.current ||
        phase === 'downloading' || phase === 'ready') return null;

    // Rust clears pending at check start, so the old Download action is no longer valid.
    commitUpdateState({ ...IDLE_UPDATE, phase: 'checking' });
    try {
      activeCheckRef.current = desktop.updaterCheck(sourceOverride ? { sourceOverride } : {});
      const res = await activeCheckRef.current;
      if (!updateMountedRef.current || busyActionRef.current === 'route') return null;
      const available = res?.status === 'available' && res.version;
      commitUpdateState({
        ...IDLE_UPDATE,
        phase: available ? 'available' : 'up-to-date',
        info: res || null,
      });
      if (silent && available && shouldAutoPromptUpdate({
        checkResult: res,
        config: updateConfigRef.current,
        dismissedVersions: dismissedUpdateVersionsRef.current,
      })) {
        setShowUpdaterDialog(cur => cur || 'auto');
      }
      return res;
    } catch (e) {
      if (!updateMountedRef.current || busyActionRef.current === 'route') return null;
      if (silent && phase === 'idle') commitUpdateState(IDLE_UPDATE);
      else reportFailure(e);
      return null;
    } finally {
      activeCheckRef.current = null;
    }
  };

  const saveUpdateConfig = async (patch, { forceCheck = false } = {}) => {
    const phase = updateStateRef.current.phase;
    const route = 'source' in patch ||
      ('customMirror' in patch && updateConfigRef.current.source === 'mirror');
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
    if (route && (forceCheck || phase === 'available' || phase === 'checking')) {
      await runUpdateCheck({ sourceOverride: saved.source });
    } else if (route && (phase === 'up-to-date' || phase === 'error')) {
      commitUpdateState(IDLE_UPDATE);
    } else if (updateStateRef.current.errorCode === 'preferences') {
      commitUpdateState(prev => ({ ...prev, error: '', errorCode: '' }));
    }
    return saved;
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

  const handleRemindLater = version => {
    if (version) dismissedUpdateVersionsRef.current.add(version);
    setShowUpdaterDialog(false);
  };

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
    if (updateConfig.autoCheck && updateStateRef.current.phase === 'idle') {
      void runUpdateCheck({ silent: true });
    }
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
        if (normalized.autoCheck && normalized.pubkeyConfigured) {
          const delayMs =
            typeof window !== 'undefined' && Number.isFinite(window.__VESPER_UPDATER_DELAY_MS__)
              ? Math.max(0, Number(window.__VESPER_UPDATER_DELAY_MS__))
              : 4000;
          checkTimer = setTimeout(() => {
            if (active) checkOnStartup();
          }, delayMs);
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
    showUpdaterDialog,
    setShowUpdaterDialog,
    updaterBusy,
    updateSummary,
    updateAttention,
    runUpdateCheck,
    handleChangeUpdateSource,
    handleSaveCustomMirror,
    handleToggleAutoCheck,
    handleSkipUpdateVersion,
    handleRemindLater,
    handleSwitchSourceAndRetry,
    startUpdateDownload,
    installDownloadedUpdate,
  };
}
