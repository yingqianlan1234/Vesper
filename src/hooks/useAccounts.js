import { makeFmState } from '../playback-state.js';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// Retry the saved login, never the user-operated authorization flow.
const QQ_RETRY_MS = [2000, 10000];

/**
 * 封装网易云与 QQ 音乐账号认证、启动会话恢复、扫码轮询、网页授权、退出清理与 QQ 诊断。
 */
export function useAccounts({
  getProvider,
  capabilities,
  platformFlavor,
  canUseQq,
  qqWorkspace,
  activeRef,
  workRef,
  update,
  account,
  identity,
  browse,
  qrRequest,
  fm,
  qqSaved,
  setFmStageProvider,
  recommendationPending,
  listening,
  saved,
  playback,
  errorText,
  clearProviderSavedState,
  stopProviderPlayback,
  cancelPlaylistFill,
  restoreSaved,
  restoreQq,
  loadLikedIds,
  resetNeteaseBrowseState,
  clearPicker,
}) {
  const [qqWebOpen, setQqWebOpen] = useState(false);
  const [qqLoginNotice, setQqLoginNotice] = useState('');
  const checkingLogin = useRef(null);
  useEffect(() => {
    if (!qqLoginNotice) return;
    const timer = window.setTimeout(() => setQqLoginNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [qqLoginNotice]);
  const [qr, setQr] = useState(null);
  const [qqDiagnostic, setQqDiagnostic] = useState(null);
  const [qqDiagnosticEnabled, setQqDiagnosticEnabled] = useState(false);
  const qqDiagnosticOn = useRef(false);
  const bootProvider = useRef('netease');
  const qqCheck = useRef(null);
  const lastWakeCheck = useRef(-Infinity);

  const refreshQqDiagnostic = async () => {
    if (!qqDiagnosticOn.current) return;
    try {
      const result = await invoke('qq_playback_diagnostic');
      if (qqDiagnosticOn.current) setQqDiagnostic(result.diagnostic);
    } catch {
      if (qqDiagnosticOn.current) setQqDiagnostic(null);
    }
  };

  const toggleQqDiagnostic = async () => {
    const enabled = !qqDiagnosticOn.current;
    try {
      const result = await invoke('qq_playback_diagnostic', { enabled });
      qqDiagnosticOn.current = enabled;
      setQqDiagnosticEnabled(enabled);
      setQqDiagnostic(result.diagnostic);
    } catch {
      update('qqmusic', { message: 'QQ 诊断开关不可用' });
    }
  };

  const resetFm = id => {
    fm.current[id] = makeFmState(fm.current[id].generation + 1);
    if (id === 'qqmusic') qqSaved.current.fm = null;
    setFmStageProvider(current => current === id ? null : current);
    update(id, { fmError: '' });
  };

  const clearAccountContent = id => {
    clearProviderSavedState(id);
    resetFm(id);
    if (id === 'netease') {
      recommendationPending.current = false;
      resetNeteaseBrowseState();
      clearPicker();
    }
    identity.current[id].next();
    browse.current[id].next();
    stopProviderPlayback(id);
    update(id, {
      songs: [],
      lists: [],
      recommendLists: null,
      queue: null,
      listPage: 0,
      listsBusy: false,
      qqPlaylist: null,
      qqTrackPage: 0,
      qqHasMore: null,
      searching: false,
      trackOrigin: 'unknown',
      message: '',
      searchType: 1,
      searchTotal: null,
      searchItems: [],
      storageStatus: '',
      title: '发现音乐',
    });
  };

  const loadLists = async (id, token, page = 1, append = false) => {
    if (!account.current[id].isCurrent(token)) return;
    update(id, { ...(append ? {} : { lists: [] }), listsBusy: true, listStatus: '正在加载歌单…' });
    try {
      const p = await getProvider(id);
      const d = await p.getPlaylists({ page });
      if (!account.current[id].isCurrent(token)) return;
      if (!Array.isArray(d.playlist)) throw Error('歌单列表数据不完整');
      const items = append
        ? [
            ...workRef.current[id].lists,
            ...d.playlist.filter(
              x => !workRef.current[id].lists.some(old => String(old.id) === String(x.id))
            ),
          ]
        : d.playlist;
      update(id, {
        lists: items,
        listPage: page,
        listsBusy: false,
        listStatus:
          id === 'qqmusic'
            ? d.playlist.length
              ? ''
              : '本页没有更多歌单'
            : d.more
              ? '仅显示部分歌单（最多 100 个）'
              : d.more === false
                ? items.length
                  ? ''
                  : '暂无歌单'
                : '歌单列表分页状态未知（最多 100 个）',
      });
    } catch (e) {
      if (account.current[id].isCurrent(token)) {
        update(id, { listsBusy: false, listStatus: '歌单加载失败：' + errorText(e) });
      }
    }
  };

  const restore = async (id = activeRef.current, attempt = 0) => {
    const qq = id === 'qqmusic' && platformFlavor.qqmusic !== 'mock';
    if (qq && (qqWebOpen || workRef.current[id].accountBusy ||
      account.current[id].isCurrent(qqCheck.current))) return;
    const token = account.current[id].next();
    if (qq) {
      qqCheck.current = token;
      if (!attempt) lastWakeCheck.current = -Infinity;
    }
    // A background check must not block logout or a fresh authorization.
    update(id, { accountBusy: attempt === 0, accountIdentityVerified: false });
    try {
      const p = await getProvider(id);
      if (!account.current[id].isCurrent(token)) return;
      if (!p.capabilities.restoreSession) {
        clearAccountContent(id);
        update(id, { profile: null, identityUnknown: false, lists: [], listStatus: '' });
        return;
      }
      const d = await p.restoreSession();
      if (!account.current[id].isCurrent(token)) return;
      const next = d?.profile;
      // Only an explicit null denotes an empty vault. A malformed response is not logout.
      if (qq && next !== null && !next?.userId) throw Error('QQ 账号资料不完整');
      if (!d || !Object.hasOwn(d, 'profile') || (next != null && !next.userId)) {
        clearAccountContent(id);
        update(id, {
          profile: null,
          identityUnknown: true,
          listStatus: '账号资料不完整，请刷新账号',
        });
        return;
      }
      const old = workRef.current[id];
      // Rechecking a suspended but unchanged QQ identity must not stop a playing track.
      const sameQq = qq && next?.userId && next.userId === old.profile?.userId;
      if (!sameQq && ((old.profile?.userId || null) !== (next?.userId || null) || old.identityUnknown)) {
        clearAccountContent(id);
      }
      update(id, {
        profile: next || null, identityUnknown: false,
        accountIdentityVerified: Boolean(next?.userId),
        ...(qq ? { qqIssue: null } : {}),
      });
      if (id === 'netease' && next?.userId) {
        void restoreSaved(
          next.userId,
          identity.current.netease.current(),
          playback.current.current()
        );
        void loadLikedIds(token, next.userId);
      }
      if (id === 'qqmusic' && next?.userId && !sameQq) {
        await restoreQq(next.userId, identity.current.qqmusic.current());
      }
      if (next?.userId && capabilities[id].getPlaylists) await loadLists(id, token);
      else update(id, { lists: [], listStatus: '' });
    } catch (e) {
      if (!account.current[id].isCurrent(token)) return;
      if (qq) {
        // An account check can reject our authorization without proving that it expired.
        // Suspend account actions on rejection; the prior queue and audio are not logout targets.
        const rejected = e?.code === 'auth';
        const storage = e?.code === 'storage';
        const retry = !rejected && !storage;
        update(id, {
          ...(!retry ? { identityUnknown: true } : {}),
          qqIssue: { attempt, retry, offerLogin: rejected || (retry && attempt >= QQ_RETRY_MS.length) },
          listsBusy: false,
          listStatus: rejected ? 'QQ 身份未确认，请刷新或重新授权'
            : storage ? '无法读取本机 QQ 登录状态，请检查系统凭据后刷新'
              : '暂时无法验证 QQ 账号，请稍后刷新',
        });
      } else {
        update(id, { listStatus: '账号刷新失败：' + errorText(e) });
      }
    } finally {
      if (qq && qqCheck.current === token) qqCheck.current = null;
      if (account.current[id].isCurrent(token)) update(id, { accountBusy: false });
    }
  };

  const retryQq = useEffectEvent((issue, event) => {
    const current = workRef.current.qqmusic;
    if (current.qqIssue !== issue || current.accountBusy || qqWebOpen ||
        navigator.onLine === false || account.current.qqmusic.isCurrent(qqCheck.current)) return;
    if (event?.type === 'focus') {
      if (activeRef.current !== 'qqmusic') return;
      const now = performance.now();
      if (now - lastWakeCheck.current < 5000) return;
      lastWakeCheck.current = now;
    }
    void restore('qqmusic', issue.attempt + 1);
  });

  const issue = qqWorkspace.qqIssue;
  const busy = qqWorkspace.accountBusy;
  useEffect(() => {
    if (!issue?.retry || busy || qqWebOpen) return;
    const delay = QQ_RETRY_MS[issue.attempt];
    const timer = delay == null ? null : window.setTimeout(() => retryQq(issue), delay);
    const wake = event => retryQq(issue, event);
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
    };
  }, [issue, busy, qqWebOpen]);

  const closeQr = () => {
    const id = qr?.provider || 'netease';
    qrRequest.current.next();
    setQr(null);
    getProvider(id)
      .then(p => p.qrCancel())
      .catch(e => update(id, { message: errorText(e) }));
  };

  const beginAccountChange = id => {
    browse.current[id].next();
    const { message } = workRef.current[id];
    update(id, {
      accountBusy: true,
      accountIdentityVerified: false,
      searching: false,
      ...(['正在搜索…', '正在加载…', '正在加载歌单…', '正在读取本地记录…'].includes(message)
        ? { message: '' } : {}),
    });
  };

  const login = async () => {
    const id = activeRef.current;
    const token = account.current[id].next();
    beginAccountChange(id);
    try {
      const p = await getProvider(id);
      if (id === 'netease') {
        const qrToken = qrRequest.current.next();
        const d = await p.login();
        if (!qrRequest.current.isCurrent(qrToken) || !account.current[id].isCurrent(token)) return;
        if (!d?.image) throw Error('未取得登录二维码');
        setQr({ ...d, provider: id });
      } else if (id === 'qqmusic' && platformFlavor.qqmusic !== 'mock') {
        setQqLoginNotice('');
        const d = await p.login();
        if (!account.current[id].isCurrent(token)) return;
        if (d?.opened !== true) throw Error('无法打开 QQ 授权窗口');
        update(id, { message: '' });
        setQqWebOpen(true);
      } else {
        const d = await p.login();
        if (!account.current[id].isCurrent(token)) return;
        clearAccountContent(id);
        update(id, {
          profile: d.profile,
          identityUnknown: false,
          message: '已进入 QQ 模拟账号',
        });
        await loadLists(id, token);
      }
    } catch (e) {
      if (account.current[id].isCurrent(token)) {
        if (id === 'qqmusic') setQqLoginNotice(`登录失败，点击登录重试。${errorText(e)}`);
        update(id, { message: id === 'netease' ? '登录失败：' + errorText(e) : errorText(e) });
      }
    } finally {
      if (account.current[id].isCurrent(token)) update(id, { accountBusy: false });
    }
  };

  const endQqLogin = async (message, closed = false) => {
    const token = account.current.qqmusic.next();
    setQqWebOpen(false);
    update('qqmusic', { accountBusy: !closed });
    if (closed) {
      setQqLoginNotice(message);
      return;
    }
    try {
      const p = await getProvider('qqmusic');
      await p.loginCancel();
      if (account.current.qqmusic.isCurrent(token)) setQqLoginNotice(message);
    } catch (e) {
      if (account.current.qqmusic.isCurrent(token)) setQqLoginNotice('无法关闭登录窗口，' + errorText(e));
    } finally {
      if (account.current.qqmusic.isCurrent(token)) update('qqmusic', { accountBusy: false });
    }
  };
  const cancelQqWeb = () => endQqLogin('已取消登录，可重新扫码');

  const completeQqWeb = async (manual = true) => {
    if (!qqWebOpen) return;
    const id = 'qqmusic';
    const token = account.current[id].current();
    if (checkingLogin.current === token) return;
    checkingLogin.current = token;
    let verified = false;
    try {
      const p = await getProvider(id);
      if (!account.current[id].isCurrent(token)) return;
      const d = await p.loginComplete();
      if (!account.current[id].isCurrent(token)) return;
      if (d?.closed) return endQqLogin('登录窗口已关闭，可重新扫码', true);
      if (d?.pending) {
        if (manual) update(id, { message: '正在等待手机确认…' });
        return;
      }
      const user = d?.profile;
      if (!user?.userId) throw Error('QQ 账号资料不完整');
      verified = true;
      const switched = workRef.current[id].profile?.userId !== user.userId;
      if (switched) clearAccountContent(id);
      update(id, {
        profile: user, identityUnknown: false, accountIdentityVerified: true,
        qqIssue: null, message: '', accountBusy: true,
      });
      setQqWebOpen(false);
      if (switched) await restoreQq(user.userId, identity.current.qqmusic.current());
      if (!account.current[id].isCurrent(token)) return;
      setQqLoginNotice('已登录 QQ 音乐');
      if (p.capabilities.getPlaylists) await loadLists(id, token);
    } catch (e) {
      if (account.current[id].isCurrent(token)) {
        if (verified) {
          setQqLoginNotice('已登录，歌单恢复失败，请刷新账号');
          return;
        }
        return endQqLogin('登录未完成，请重新扫码。' + errorText(e));
      }
    } finally {
      if (checkingLogin.current === token) checkingLogin.current = null;
      if (verified && account.current[id].isCurrent(token)) {
        update(id, { accountBusy: false });
      }
    }
  };

  const pollQq = useEffectEvent(() => completeQqWeb(false));
  const expireQq = useEffectEvent(() => endQqLogin('登录超时，请重新扫码'));
  useEffect(() => {
    if (!qqWebOpen) return;
    const poll = window.setInterval(() => void pollQq(), 1500);
    const timeout = window.setTimeout(() => void expireQq(), 180000);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(timeout);
    };
  }, [qqWebOpen]);

  const logout = async () => {
    const id = activeRef.current;
    cancelPlaylistFill(id);
    const token = account.current[id].next();
    beginAccountChange(id);
    const previousFm = id === 'qqmusic' ? fm.current.qqmusic : null;
    const previousQueue = previousFm ? qqSaved.current.fm : null;
    if (previousFm) {
      resetFm(id);
      fm.current.qqmusic.suspended = true;
    }
    try {
      const p = await getProvider(id);
      const result = await p.logout();
      if (!account.current[id].isCurrent(token)) return;
      if (result?.localCleared !== true) throw Error('无法确认本机退出状态');
      clearAccountContent(id);
      update(id, {
        profile: null,
        identityUnknown: false,
        ...(id === 'qqmusic' ? { qqIssue: null } : {}),
        listStatus: '',
        message:
          id === 'qqmusic' && platformFlavor.qqmusic === 'mock'
            ? '已退出模拟账号'
            : result.remoteRevoked
              ? '已退出登录'
              : '本机已退出，远端状态未确认',
      });
    } catch (e) {
      if (account.current[id].isCurrent(token)) {
        if (previousFm) {
          fm.current.qqmusic = {
            ...previousFm, generation: fm.current.qqmusic.generation,
            pending: null, autoStart: false, waitingFor: null,
          };
          qqSaved.current.fm = previousQueue;
        }
        update(id, { message: '退出失败：' + errorText(e), ...(previousFm ? { fmError: previousFm.error } : {}) });
      }
    } finally {
      if (account.current[id].isCurrent(token)) update(id, { accountBusy: false });
    }
  };

  useEffect(() => {
    let active = true;
    const fmStates = fm.current;
    (async () => {
      try {
        const last = await invoke('playback_state_load', { provider: 'last' });
        if (!active) return;
        bootProvider.current =
          canUseQq && last?.status === 'ok' && last.provider === 'qqmusic' ? 'qqmusic' : 'netease';
      } catch {}
      if (!active) return;
      if (bootProvider.current === 'qqmusic') {
        await restore('qqmusic');
        if (!active) return;
      }
      await restore('netease');
    })();
    return () => {
      active = false;
      for (const id of ['netease', 'qqmusic']) {
        account.current[id].next();
        identity.current[id].next();
        browse.current[id].next();
        fmStates[id] = makeFmState(fmStates[id].generation + 1);
      }
      qrRequest.current.next();
      playback.current.next();
      listening.current.clear();
      if (saved.current.timer) clearTimeout(saved.current.timer);
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    let unlisten;
    Promise.resolve()
      .then(() =>
        listen('qq-auth-cleanup-failed', () =>
          update('qqmusic', { message: 'QQ 授权临时数据未能清理，请检查本机应用数据' })
        )
      )
      .then(fn => {
        if (stopped) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      stopped = true;
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    if (!qr) return;
    const id = qr.provider;
    const token = qrRequest.current.current();
    let timer;
    let active = true;
    const poll = async () => {
      try {
        const p = await getProvider(id);
        const d = await p.qrCheck();
        if (!active || !qrRequest.current.isCurrent(token)) return;
        if (d.code === 803) {
          setQr(null);
          const accountToken = account.current[id].next();
          const userId = d.profile?.userId || null;
          const old = workRef.current[id];
          if ((old.profile?.userId || null) !== userId || !userId) clearAccountContent(id);
          update(id, {
            profile: userId ? d.profile : null,
            identityUnknown: !userId,
            message: userId ? '登录成功' : '账号身份待确认',
            listStatus: userId ? '' : '账号资料不完整，请刷新账号',
          });
          if (id === 'netease' && userId) {
            void restoreSaved(
              userId,
              identity.current.netease.current(),
              playback.current.current()
            );
            void loadLikedIds(accountToken, userId);
          }
          if (userId && capabilities[id].getPlaylists) loadLists(id, accountToken);
          return;
        }
        if (d.code === 800) {
          setQr(null);
          update(id, { message: '二维码已过期或被拒绝，请重新登录' });
          return;
        }
      } catch (e) {
        if (active && qrRequest.current.isCurrent(token)) {
          update(id, { message: '登录失败：' + errorText(e) });
          setQr(null);
          getProvider(id)
            .then(p => p.qrCancel())
            .catch(() => {});
        }
        return;
      }
      if (active) timer = setTimeout(poll, 2500);
    };
    timer = setTimeout(poll, 2500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [qr]);

  return {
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
  };
}
