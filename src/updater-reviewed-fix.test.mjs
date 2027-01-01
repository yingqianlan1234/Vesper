import { test } from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { useUpdater } from './hooks/useUpdater.js';

async function scenario(run, { initialSource = 'github', autoCheck = false } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let api, progress, deferred;
  let pending = false;
  let source = initialSource;
  let badMirror = initialSource !== 'mirror';
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    transformCallback(handler) { progress = handler; return 1; },
    invoke: async () => 1,
  };
  const calls = [];
  const desktop = {
    updaterConfigGet: async () => ({ autoCheck, pubkeyConfigured: true, source }),
    updaterConfigSet: async patch => {
      if (patch.customMirror) badMirror = true;
      source = patch.source ?? source;
      return { source, ...patch };
    },
    updaterCheck: async args => {
      const route = args.sourceOverride ?? source;
      calls.push(['check', route]);
      pending = false; // Rust invalidates its previous pending package at check start.
      if (route === 'mirror' && badMirror) throw Object.assign(new Error('模拟镜像连接失败'), { code: 'network' });
      if (deferred) {
        const wait = deferred;
        deferred = null;
        await wait;
      }
      pending = true;
      return { status: 'available', version: '1.6.2', source: route };
    },
    updaterDownload: async () => {
      calls.push(['download', pending]);
      if (!pending) throw new Error('请先检查更新');
      return { version: '1.6.2', totalBytes: 125 };
    },
  };
  function Harness() {
    api = useUpdater({ canAppUpdater: true, desktop, errorText: e => e.message });
    return createElement('span', null, api.updateState.phase);
  }
  const root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(createElement(Harness)); });
  try {
    await run({
      get api() { return api; },
      get pending() { return pending; },
      calls,
      desktop,
      emit(percent, version = '1.6.2') {
        progress({ payload: { version, percent, downloadedBytes: percent, totalBytes: 100 } });
      },
      deferCheck() {
        let finish;
        deferred = new Promise((resolve, reject) => {
          finish = error => error ? reject(error) : resolve();
        });
        return finish;
      },
    });
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    for (const key of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) delete globalThis[key];
  }
}

function assertMirrorError(h) {
  assert.equal(h.api.updateConfig.source, 'mirror');
  assert.equal(h.api.updateState.phase, 'error');
  assert.equal(h.api.updateState.info, null);
  assert.equal(h.api.updateState.error, '模拟镜像连接失败');
  assert.equal(h.pending, false);
}

test('切换到不可用镜像时不保留旧的可下载状态', () => scenario(async h => {
  await act(async () => { await h.api.runUpdateCheck(); });
  assert.equal(h.api.updateState.phase, 'available');
  await act(async () => { await h.api.handleChangeUpdateSource('mirror'); });
  assertMirrorError(h);
  await act(async () => { await h.api.startUpdateDownload(); });
  assert.deepEqual(h.calls, [['check', 'github'], ['check', 'mirror']]);
  await act(async () => { await h.api.handleSwitchSourceAndRetry('github'); });
  await act(async () => { await h.api.startUpdateDownload(); });
  assert.equal(h.api.updateState.phase, 'ready');
}));

test('首次静默检查在途时换源，旧响应不会变成可下载版本', () => scenario(async h => {
  const finish = h.deferCheck();
  let auto, changing;
  await act(async () => { auto = h.api.runUpdateCheck({ silent: true }); });
  assert.equal(h.api.updateState.phase, 'checking');
  await act(async () => {
    changing = h.api.handleChangeUpdateSource('mirror');
    await h.api.startUpdateDownload();
  });
  assert.equal(h.api.updaterBusy, true);
  assert.deepEqual(h.calls, [['check', 'github']]);
  await act(async () => { finish(); await Promise.all([auto, changing]); });
  assertMirrorError(h);
  assert.deepEqual(h.calls, [['check', 'github'], ['check', 'mirror']]);
}));

test('保存不可用的自定义镜像时丢弃此前的可下载结果', () => scenario(async h => {
  await act(async () => { await h.api.runUpdateCheck(); });
  assert.equal(h.api.updateState.phase, 'available');
  await act(async () => { await h.api.handleSaveCustomMirror('https://mirror.invalid/'); });
  assertMirrorError(h);
  assert.equal(h.api.updateConfig.customMirror, 'https://mirror.invalid/');
}, { initialSource: 'mirror' }));

test('手动检查遇到旧源报错时仍能完成换源，不重复检查', () => scenario(async h => {
  const fail = h.deferCheck();
  let checking, switching;
  await act(async () => {
    checking = h.api.runUpdateCheck();
    switching = h.api.handleChangeUpdateSource('github');
    await h.api.runUpdateCheck();
    fail(new Error('旧源超时'));
    await Promise.all([checking, switching]);
  });
  assert.deepEqual(h.calls, [['check', 'mirror'], ['check', 'github']]);
  assert.equal(h.api.updaterBusy, false);
  assert.equal(h.api.updateState.info.source, 'github');
  assert.equal(h.api.updateState.phase, 'available');
}, { initialSource: 'mirror' }));

test('下载进度仅对当前下载有效，迟到事件不能覆盖失败或已就绪状态', () => scenario(async h => {
  await act(async () => { await h.api.runUpdateCheck(); });
  let fail;
  h.desktop.updaterDownload = () => new Promise((_, reject) => { fail = reject; });
  let downloading;
  await act(async () => {
    downloading = h.api.startUpdateDownload();
    h.emit(40);
    h.emit(80, '1.6.0');
    await h.api.handleChangeUpdateSource('mirror');
  });
  assert.equal(h.api.updateState.progress.percent, 40);
  assert.equal(h.api.updateConfig.source, 'github');
  await act(async () => { fail(new Error('下载失败')); await downloading; h.emit(90); });
  assert.equal(h.api.updateState.phase, 'error');
  assert.equal(h.api.updateState.error, '下载失败');
  assert.equal(h.api.updateState.progress, null);
  h.desktop.updaterDownload = async () => ({ version: '1.6.2', totalBytes: 125 });
  await act(async () => { await h.api.runUpdateCheck(); await h.api.startUpdateDownload(); h.emit(95); });
  assert.equal(h.api.updateState.phase, 'ready');
  assert.equal(h.api.updateState.progress.percent, 100);
  assert.equal(h.api.updateState.progress.downloadedBytes, 125);
}));

test('已下载后改源清除失效的就绪状态并重检，非路由设置失败或安装失败仍保留可重试安装', () => scenario(async h => {
  let attempts = 0;
  h.desktop.updaterInstall = async () => {
    if (++attempts === 1) throw Object.assign(new Error('安装失败'), { code: 'upstream' });
  };
  await act(async () => {
    await h.api.installDownloadedUpdate();
    await h.api.runUpdateCheck();
    await h.api.startUpdateDownload();
  });
  assert.equal(h.api.updateState.phase, 'ready');
  await act(async () => {
    await h.api.handleChangeUpdateSource('mirror');
  });
  assertMirrorError(h);
  await act(async () => {
    await h.api.handleSwitchSourceAndRetry('github');
    await h.api.startUpdateDownload();
  });
  assert.equal(h.api.updateState.phase, 'ready');
  assert.equal(attempts, 0);
  h.desktop.updaterConfigSet = async () => { throw new Error('设置写入失败'); };
  await act(async () => { await h.api.handleToggleAutoCheck(true); });
  assert.equal(h.api.updateState.phase, 'ready');
  assert.equal(h.api.updateState.error, '设置写入失败');
  await act(async () => { await h.api.installDownloadedUpdate(); });
  assert.equal(h.api.updateState.phase, 'ready');
  assert.equal(h.api.updateState.error, '安装失败');
  assert.equal(h.api.updateState.errorCode, 'install');
  await act(async () => { await Promise.all([h.api.installDownloadedUpdate(), h.api.installDownloadedUpdate()]); });
  assert.equal(attempts, 2);
}));

test('通报按目标版本跨重启、线路和通道去重，角标与手动下载不受影响', async () => {
  const check = h => act(async () => { await h.api.runUpdateCheck({ silent: true }); });
  let saved;
  await scenario(async h => {
    await check(h);
    assert.equal(h.api.showUpdaterDialog, 'auto');
    saved = Object.entries(window.localStorage);
    assert.equal(saved.length, 1);
    await act(async () => { h.api.setShowUpdaterDialog(false); });
    await check(h);
    assert.equal(h.api.showUpdaterDialog, false);
    assert.equal(h.api.updateAttention, true);
    await act(async () => { await h.api.startUpdateDownload(); });
    assert.equal(h.api.updateState.phase, 'ready');
  }, { autoCheck: true });

  await scenario(async h => {
    for (const [key, value] of saved) window.localStorage.setItem(key, value);
    await check(h);
    assert.equal(h.api.showUpdaterDialog, false);
    await act(async () => { await h.api.handleChangeUpdateChannel('beta'); });
    let version = 'v1.6.2';
    h.desktop.updaterCheck = async () => ({ status: 'available', version, channel: 'beta', source: 'mirror' });
    await check(h);
    assert.equal(h.api.showUpdaterDialog, false);
    version = '1.6.3-beta.1';
    await check(h);
    assert.equal(h.api.showUpdaterDialog, 'auto');
    await act(async () => { h.api.setShowUpdaterDialog(false); });
    await act(async () => { await h.api.runUpdateCheck(); });
    assert.equal(h.api.showUpdaterDialog, false);
    assert.equal(h.api.updateState.info.version, version);
  }, { autoCheck: true });
});

test('隐藏期间变为最新或检查失败，不消耗版本提醒也不弹过期通报', () => scenario(async h => {
  let visibility = 'hidden';
  Object.defineProperty(document, 'visibilityState', { get: () => visibility });
  const check = () => act(async () => { await h.api.runUpdateCheck({ silent: true }); });
  const fetchUpdate = h.desktop.updaterCheck;
  await check();
  h.desktop.updaterCheck = async () => ({ status: 'up-to-date' });
  await check();
  visibility = 'visible';
  await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
  assert.equal(h.api.showUpdaterDialog, false);
  h.desktop.updaterCheck = async () => { throw new Error('离线'); };
  await check();
  assert.equal(h.api.showUpdaterDialog, false);
  assert.equal(window.localStorage.length, 0);
  h.desktop.updaterCheck = fetchUpdate;
  await check();
  assert.equal(h.api.showUpdaterDialog, 'auto');
}, { autoCheck: true }));

test('窗口隐藏时不消耗通报，禁用存储时本次运行只提示一次', () => scenario(async h => {
  let visibility = 'hidden';
  Object.defineProperty(document, 'visibilityState', { get: () => visibility });
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('不可用'); } });
  await act(async () => { await h.api.runUpdateCheck({ silent: true }); });
  assert.equal(h.api.showUpdaterDialog, false);
  visibility = 'visible';
  await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
  assert.equal(h.api.showUpdaterDialog, 'auto');
  await act(async () => { h.api.setShowUpdaterDialog(false); });
  await act(async () => { await h.api.runUpdateCheck({ silent: true }); });
  assert.equal(h.api.showUpdaterDialog, false);
}, { autoCheck: true }));

test('自动检查在途时关闭开关，待返回的新版不弹窗', () => scenario(async h => {
  const finish = h.deferCheck();
  let checking;
  await act(async () => { checking = h.api.runUpdateCheck({ silent: true }); });
  await act(async () => { await h.api.handleToggleAutoCheck(false); });
  await act(async () => { finish(); await checking; });
  assert.equal(h.api.showUpdaterDialog, false);
  assert.equal(window.localStorage.length, 0);
}, { autoCheck: true }));

test('启动延时内已手动检查或关闭自动检查，定时器不会覆盖结果', async t => {
  let fire;
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms !== 4000) return schedule(fn, ms, ...args);
    fire = fn;
  });
  await scenario(async h => {
    await act(async () => { await h.api.runUpdateCheck(); });
    await act(async () => { fire(); });
    assert.deepEqual(h.calls, [['check', 'github']]);
  }, { autoCheck: true });
  await scenario(async h => {
    await act(async () => { await h.api.handleToggleAutoCheck(false); });
    await act(async () => { fire(); });
    assert.deepEqual(h.calls, []);
  }, { autoCheck: true });
});

test('切换更新通道清空 ready 状态并按新通道重新检查，只读版本查询不影响下载就绪', () => scenario(async h => {
  let channel = 'stable';
  h.desktop.updaterChannelVersions = async () => ({
    source: 'github',
    stableVersion: '1.6.2',
    betaRawVersion: '1.6.3-pre.1',
    betaVersion: '1.6.3-pre.1',
    stableError: null,
    betaError: null,
  });
  const baseSet = h.desktop.updaterConfigSet;
  h.desktop.updaterConfigSet = async patch => {
    if (patch.channel) channel = patch.channel;
    const base = await baseSet(patch);
    return { ...base, channel };
  };
  const baseCheck = h.desktop.updaterCheck;
  h.desktop.updaterCheck = async args => {
    const activeChannel = args.channelOverride ?? channel;
    const res = await baseCheck(args);
    return {
      ...res,
      channel: activeChannel,
      version: activeChannel === 'beta' ? '1.6.3-pre.1' : '1.6.2',
    };
  };

  await act(async () => {
    await h.api.runUpdateCheck();
    await h.api.startUpdateDownload();
  });
  assert.equal(h.api.updateState.phase, 'ready');
  await act(async () => {
    await h.api.refreshChannelVersions();
  });
  assert.equal(h.api.updateState.phase, 'ready');
  assert.equal(h.api.channelVersions.stableVersion, '1.6.2');
  assert.equal(h.api.channelVersions.betaVersion, '1.6.3-pre.1');

  await act(async () => {
    await h.api.handleChangeUpdateChannel('beta');
  });
  assert.equal(h.api.updateConfig.channel, 'beta');
  assert.equal(h.api.updateState.phase, 'available');
  assert.equal(h.api.updateState.info?.version, '1.6.3-pre.1');
  assert.equal(h.api.updateState.info?.channel, 'beta');
}));

test('关闭自动检查更新时启动不主动查询通道版本号', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = { transformCallback: () => 1, invoke: async () => 1 };
  let versionCalls = 0;
  let api;
  const desktop = {
    updaterConfigGet: async () => ({ autoCheck: false, pubkeyConfigured: true, source: 'github', channel: 'stable' }),
    updaterChannelVersions: async () => {
      versionCalls++;
      return { source: 'github', stableVersion: '1.6.2', betaVersion: '1.6.3-pre.1' };
    },
  };
  function Harness() {
    api = useUpdater({ canAppUpdater: true, desktop, errorText: e => e.message });
    return createElement('span', null, api.updateConfig.channel);
  }
  const root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(createElement(Harness)); });
  try {
    assert.equal(versionCalls, 0);
    await act(async () => { await api.refreshChannelVersions(); });
    assert.equal(versionCalls, 1);
    assert.equal(api.channelVersions.betaVersion, '1.6.3-pre.1');
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    for (const key of ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT']) delete globalThis[key];
  }
});
