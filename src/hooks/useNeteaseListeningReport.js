import { useEffect, useRef, useState } from 'react';

const signedInAccount = workspace =>
  !workspace?.identityUnknown && workspace?.profile?.userId
    ? String(workspace.profile.userId) : null;

export function useNeteaseListeningReport({ supported, workspace, workRef, identity, listening, getProvider }) {
  const accountId = signedInAccount(workspace);
  const generation = identity.current.netease.current();
  const [display, setDisplay] = useState({ accountId: null, generation: null, enabled: false, message: '' });
  const [busy, setBusy] = useState(false);
  const pendingToggle = useRef(false);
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
      const stillAllowed = () => {
        const current = workRef.current.netease;
        return permission && permission === consent.current &&
          permission.accountId === String(report.accountId) &&
          identity.current.netease.isCurrent(permission.generation) &&
          permission.accountId === signedInAccount(current) && !current.accountBusy;
      };
      if (!stillAllowed()) return;
      void (async () => {
        try {
          const provider = await getProvider('netease');
          if (!stillAllowed()) return;
          await provider.reportListening({
            accountId: permission.accountId,
            permit: report.permit,
            seconds: report.seconds,
            ended: report.ended,
          });
          if (stillAllowed()) setDisplay({
            accountId: permission.accountId, generation: permission.generation, enabled: true,
            message: '请求已送达；是否计入官方时长，请在网易云查看。',
          });
        } catch (error) {
          if (!stillAllowed()) return;
          const needsLogin = error?.code === 'auth';
          const stopped = needsLogin || error?.code === 'permission';
          if (stopped) {
            consent.current = null;
            tracker.setReportingAllowed(false);
          }
          setDisplay({
            accountId: permission.accountId, generation: permission.generation, enabled: !stopped,
            message: needsLogin ? '同步已关闭。请确认当前网易云账号后重新开启。'
              : stopped ? '网易云拒绝了上报，同步已停止，不会重发。'
              : '这次记录未确认，不会自动重发。',
          });
        }
      })();
    });
    return () => tracker.setReportSink?.(null);
  }, [getProvider, identity, listening, workRef]);

  const setEnabled = async enabled => {
    if (!supported || !accountId || pendingToggle.current || workspace?.accountBusy) return;
    const stillSameAccount = () => identity.current.netease.isCurrent(generation) &&
      signedInAccount(workRef.current.netease) === accountId;
    pendingToggle.current = true;
    setBusy(true);
    if (!enabled) {
      consent.current = null;
      listening.current.setReportingAllowed(false);
      setDisplay({ accountId, generation, enabled: false, message: '' });
    }
    try {
      const provider = await getProvider('netease');
      if (enabled && !stillSameAccount()) return;
      await provider.setListeningReportEnabled({ accountId, enabled });
      if (enabled && stillSameAccount() &&
        !workRef.current.netease.accountBusy) {
        consent.current = { accountId, generation };
        listening.current.setReportingAllowed(true);
        setDisplay({ accountId, generation, enabled: true, message: '' });
      } else if (enabled) {
        // Account changed while opening the gate. Fail closed even if it is the same account later.
        await provider.setListeningReportEnabled({ accountId, enabled: false });
      }
    } catch {
      if (stillSameAccount()) {
        setDisplay({
          accountId, generation, enabled: false,
          message: enabled ? '暂时无法开启，请确认网易云登录状态。' : '本次不再上报。',
        });
      }
    } finally {
      pendingToggle.current = false;
      setBusy(false);
    }
  };

  if (!supported) return null;
  const sameAccount = display.accountId === accountId && display.generation === generation;
  return {
    signedIn: Boolean(accountId), busy: busy || workspace?.accountBusy,
    enabled: Boolean(accountId && sameAccount && display.enabled),
    message: sameAccount ? display.message : '',
    setEnabled,
  };
}
