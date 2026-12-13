import { useCallback, useEffect, useRef, useState } from 'react';

const signedInAccount = workspace =>
  !workspace?.identityUnknown && workspace?.profile?.userId
    ? String(workspace.profile.userId) : null;

const canUseVerifiedAccount = workspace => !workspace.accountBusy || workspace.accountIdentityVerified;
// Never hold music playback indefinitely if native consent setup stops responding.
const RESTORE_WAIT_MS = 300;

const preferenceKey = accountId => 'vesper.neteaseListening.v1.' + accountId;

function hasSavedOptIn(accountId) {
  try {
    return window.localStorage.getItem(preferenceKey(accountId)) === '1';
  } catch {
    return false;
  }
}

function saveOptIn(accountId, enabled) {
  try {
    if (enabled) window.localStorage.setItem(preferenceKey(accountId), '1');
    else window.localStorage.removeItem(preferenceKey(accountId));
    return true;
  } catch {
    return false;
  }
}

export function useNeteaseListeningReport({ supported, workspace, workRef, identity, listening, getProvider }) {
  const accountId = signedInAccount(workspace);
  const accountBusy = Boolean(workspace?.accountBusy);
  const generation = identity.current.netease.current();
  const [display, setDisplay] = useState({ accountId: null, generation: null, enabled: false, message: '' });
  const [toggle, setToggle] = useState(null);
  const pendingToggle = useRef(null);
  const restored = useRef(null);
  const consent = useRef(null);

  useEffect(() => {
    if (!supported || consent.current?.accountId !== accountId || consent.current?.generation !== generation) {
      consent.current = null;
      listening.current.setReportingAllowed(false);
    }
  }, [accountId, generation, supported, listening]);

  useEffect(() => {
    const tracker = listening.current;
    tracker.setReportSink?.(report => {
      const permission = consent.current;
      const sameConsent = () => {
        const current = workRef.current.netease;
        return permission && permission === consent.current &&
          permission.accountId === String(report.accountId) &&
          identity.current.netease.isCurrent(permission.generation) &&
          permission.accountId === signedInAccount(current);
      };
      const canDispatch = () => sameConsent() && canUseVerifiedAccount(workRef.current.netease);
      if (!canDispatch()) return;
      void (async () => {
        let dispatched = false;
        try {
          const provider = await getProvider('netease');
          if (!canDispatch()) return;
          dispatched = true;
          await provider.reportListening({
            accountId: permission.accountId,
            permit: report.permit,
            seconds: report.seconds,
            ended: report.ended,
          });
          if (sameConsent()) setDisplay({
            accountId: permission.accountId, generation: permission.generation, enabled: true,
            message: '请求已送达；是否计入官方时长，请在网易云查看。',
          });
        } catch (error) {
          if (!(dispatched ? sameConsent() : canDispatch())) return;
          const needsLogin = dispatched && error?.code === 'auth';
          const stopped = needsLogin || (dispatched && error?.code === 'permission');
          let cleared = true;
          if (stopped) {
            consent.current = null;
            tracker.setReportingAllowed(false);
            cleared = saveOptIn(permission.accountId, false);
          }
          setDisplay({
            accountId: permission.accountId, generation: permission.generation, enabled: !stopped,
            message: (needsLogin ? '同步已关闭。请确认当前网易云账号后重新开启。'
              : stopped ? '网易云拒绝了上报，同步已停止，不会重发。'
              : '这次记录未确认，不会自动重发。') +
              (cleared ? '' : ' 本机开关未能保存为关闭。'),
          });
        }
      })();
    });
    return () => tracker.setReportSink?.(null);
  }, [getProvider, identity, listening, workRef]);

  const setEnabled = useCallback(async (enabled, accountId, generation, restoring = false) => {
    const current = workRef.current.netease;
    const available = () => restoring
      ? canUseVerifiedAccount(workRef.current.netease)
      : !workRef.current.netease.accountBusy;
    const stillSameAccount = () => identity.current.netease.isCurrent(generation) &&
      signedInAccount(workRef.current.netease) === accountId;
    if (!supported || !accountId || signedInAccount(current) !== accountId ||
        !stillSameAccount() || !available() ||
        (pendingToggle.current?.accountId === accountId &&
         pendingToggle.current.generation === generation)) return false;
    const operation = { accountId, generation };
    pendingToggle.current = operation;
    setToggle(operation);
    let saved = true;
    if (!enabled) {
      consent.current = null;
      listening.current.setReportingAllowed(false);
      saved = saveOptIn(accountId, false);
      setDisplay({ accountId, generation, enabled: false, message: saved ? '' : '本机开关未能保存为关闭。' });
    }
    try {
      const provider = await getProvider('netease');
      if (!stillSameAccount() || (enabled && !available())) return false;
      await provider.setListeningReportEnabled({ accountId, enabled });
      // Native identity changes clear its own gate. Do not blindly disable it on
      // a stale reply: the disable command would also close a newer account's gate.
      if (enabled && stillSameAccount()) {
        if (!restoring) saved = saveOptIn(accountId, true);
        consent.current = { accountId, generation };
        listening.current.setReportingAllowed(true);
        setDisplay({ accountId, generation, enabled: true, message: saved ? '' : '无法保存开关，仅本次运行已开启。' });
      }
    } catch (error) {
      if (stillSameAccount()) {
        if (restoring && (error?.code === 'auth' || error?.code === 'permission')) {
          saved = saveOptIn(accountId, false);
        }
        setDisplay({
          accountId, generation, enabled: false,
          message: (enabled ? '暂时无法开启，请确认网易云登录状态。' : '本次不再上报。') +
            (saved ? '' : ' 本机开关未能保存为关闭。'),
        });
      }
    } finally {
      if (pendingToggle.current === operation) {
        pendingToggle.current = null;
        setToggle(null);
      }
    }
    return true;
  }, [supported, identity, workRef, listening, getProvider]);

  const restoreOptIn = useCallback((expectedAccountId) => {
    const current = workRef.current.netease;
    const accountId = signedInAccount(current);
    if (!supported || !accountId || accountId !== String(expectedAccountId) ||
        !canUseVerifiedAccount(current)) return null;
    const generation = identity.current.netease.current();
    if (restored.current?.accountId === accountId && restored.current.generation === generation) {
      return restored.current.pending;
    }
    if (pendingToggle.current?.accountId === accountId &&
        pendingToggle.current.generation === generation) return null;
    const attempt = { accountId, generation, pending: null };
    restored.current = attempt;
    // Account verification can finish before playlists. Restoration is tied to
    // this exact verified generation, not to when the playlist request completes.
    if (hasSavedOptIn(accountId)) {
      let timer;
      const enabling = setEnabled(true, accountId, generation, true).then(attempted => {
        // A newer account operation may have blocked this before IPC was sent.
        // No upstream request was made; a later verified render can restore it.
        if (!attempted && restored.current === attempt) restored.current = null;
      });
      attempt.pending = Promise.race([
        enabling,
        new Promise(resolve => { timer = setTimeout(resolve, RESTORE_WAIT_MS); }),
      ]).finally(() => {
        clearTimeout(timer);
        attempt.pending = null;
      });
    }
    return attempt.pending;
  }, [supported, identity, workRef, setEnabled]);

  useEffect(() => {
    restoreOptIn(accountId);
  }, [restoreOptIn, accountId, generation, accountBusy, workspace?.accountIdentityVerified, toggle]);

  if (!supported) return null;
  const toggleCurrentAccount = enabled => setEnabled(enabled, accountId, generation);
  const busy = toggle?.accountId === accountId && toggle.generation === generation;
  const sameAccount = display.accountId === accountId && display.generation === generation;
  return {
    signedIn: Boolean(accountId), busy: busy || accountBusy,
    enabled: Boolean(accountId && sameAccount && display.enabled),
    message: sameAccount ? display.message : '',
    setEnabled: toggleCurrentAccount,
    prepareFirstStream: restoreOptIn,
  };
}
