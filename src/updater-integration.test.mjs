import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const macos = process.argv.includes('--macos');
const required = process.argv.includes('--required');
const cached = process.argv.includes('--cached');
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
for (const n of ['MutationObserver', 'HTMLElement', 'Event', 'KeyboardEvent', 'MouseEvent']) {
  globalThis[n] = dom.window[n];
}

window.__VESPER_UPDATER_DELAY_MS__ = 20;

let nextId = 1;
const callbacks = new Map();
const listeners = new Map();
const calls = [];

let updaterConfig = {
  currentVersion: '1.1.0',
  autoCheck: true,
  promptForAllUpdates: macos,
  source: 'github',
  channel: 'stable',
  customMirror: '',
  defaultMirror: 'https://gh-proxy.com/',
  skippedVersion: null,
  skippedVersions: { stable: null, beta: null },
  pubkeyConfigured: true,
};

let nextCheckHandler = ({ source }) => ({
  status: 'available',
  currentVersion: '1.1.0',
  version: '1.1.1',
  pubDate: '2026-11-26T08:00:00Z',
  notes: '[patch]\n# Vesper 1.1.1\n- 修复桌面歌词拖动边缘闪烁',
  updateKind: 'patch',
  source,
  skipped: updaterConfig.skippedVersion === '1.1.1',
});

if (required || cached) {
  globalThis.isTauri = true;
  Object.assign(updaterConfig, {
    policyCheck: true, autoCheck: false, channel: 'beta', skippedVersion: '1.2.0',
    requiredVersion: cached ? '1.2.0' : null,
  });
  window.localStorage.setItem('vesper.updateNotice.v1:1.2.0', '1');
  nextCheckHandler = () => cached
    ? { status: 'required', requiredVersion: '1.2.0' }
    : { status: 'available', requiredVersion: '1.2.0', version: '1.2.0', skipped: true };
}

let downloadHandler = async () => {
  const emitProgress = listeners.get('vesper:app-update-progress');
  emitProgress?.({
    payload: {
      version: '1.2.0',
      downloadedBytes: 6 * 1024 * 1024,
      totalBytes: 12 * 1024 * 1024,
      percent: 50,
    },
  });
  await new Promise(r => setTimeout(r, 40));
  emitProgress?.({
    payload: {
      version: '1.2.0',
      downloadedBytes: 12 * 1024 * 1024,
      totalBytes: 12 * 1024 * 1024,
      percent: 100,
    },
  });
  return { status: 'ready', version: '1.2.0', totalBytes: 12 * 1024 * 1024 };
};

window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
window.__TAURI_INTERNALS__ = {
  transformCallback(fn) {
    const id = nextId++;
    callbacks.set(id, fn);
    return id;
  },
  invoke: async (cmd, args) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'host_capabilities':
        return {
          requiredVersion: updaterConfig.requiredVersion,
          appUpdater: true,
          globalShortcuts: !macos,
          desktopLyric: true,
          closeBehavior: !macos,
          customTitlebar: true,
        };
      case 'plugin:event|listen':
        listeners.set(args.event, callbacks.get(args.handler));
        return nextId++;
      case 'plugin:event|unlisten':
        return;
      case 'playback_state_load':
        return { status: 'empty' };
      case 'playback_state_save':
        return { saved: true };
      case 'close_behavior_get':
        return { mode: 'ask', trayAvailable: true };
      case 'netease_account':
        return { profile: null };
      case 'global_shortcuts_get':
        return { enabled: false, bindings: {} };
      case 'desktop_lyric_get':
        return { enabled: false, locked: false, position: null };
      case 'app_update_config_get':
        return { ...updaterConfig };
      case 'app_update_config_set': {
        if (typeof args?.autoCheck === 'boolean') updaterConfig.autoCheck = args.autoCheck;
        if (args?.source === 'github' || args?.source === 'mirror') updaterConfig.source = args.source;
        if (args?.channel === 'stable' || args?.channel === 'beta') updaterConfig.channel = args.channel;
        if (typeof args?.customMirror === 'string') updaterConfig.customMirror = args.customMirror;
        if (typeof args?.skippedVersion === 'string') {
          const nextSkipped = args.skippedVersion || null;
          updaterConfig.skippedVersions[updaterConfig.channel] = nextSkipped;
          updaterConfig.skippedVersion = nextSkipped;
        }
        return {
          ...updaterConfig,
          skippedVersion: updaterConfig.skippedVersions[updaterConfig.channel],
          skippedVersions: { ...updaterConfig.skippedVersions },
        };
      }
      case 'app_update_channel_versions':
        return {
          source: args?.sourceOverride || updaterConfig.source,
          stableVersion: '1.1.1',
          betaRawVersion: '1.2.0-pre.1',
          betaVersion: '1.2.0-pre.1',
          stableError: null,
          betaError: null,
        };
      case 'app_update_check': {
        const effectiveSource = args?.sourceOverride || updaterConfig.source;
        const effectiveChannel = args?.channelOverride || updaterConfig.channel;
        const res = await nextCheckHandler({ source: effectiveSource, channel: effectiveChannel });
        if (res && Object.hasOwn(res, 'requiredVersion')) updaterConfig.requiredVersion = res.requiredVersion;
        return res && typeof res === 'object' ? { channel: effectiveChannel, ...res } : res;
      }
      case 'app_update_download':
        return downloadHandler();
      case 'app_update_install':
      case 'app_update_exit':
        return null;
      default:
        throw Error('unexpected IPC ' + cmd);
    }
  },
};

const html = await readFile('dist/index.html', 'utf8');
const file = html.match(/<script\b[^>]*\bsrc="([^"]+)"/)[1];
await import(pathToFileURL(process.cwd() + '/dist/' + file.replace(/^\//, '')));

const wait = async (fn, label) => {
  for (let i = 0; i < 400; i++) {
    const val = fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, 10));
  }
  throw Error('等待更新集成状态超时：' + label + '\n' + document.body.textContent);
};
const buttonByText = text => [...document.querySelectorAll('button')].find(x => x.textContent.trim() === text);
const countCmd = name => calls.filter(c => c.cmd === name).length;

async function checkRequirement() {
  await wait(() => countCmd('app_update_check'), '关闭普通检查时仍检查最低版本');
  assert.equal(calls.find(c => c.cmd === 'app_update_check').args.policyOnly, true);
  await wait(() => buttonByText('退出 Vesper'), '不可跳过的更新');
  const assertLocked = () => {
    assert(!document.querySelector('audio, .provider-switch, .nr-update-dialog .nr-close-btn'));
    for (const text of ['跳过此版本', '稍后再说', '后台继续', '稍后重启', '关闭']) assert(!buttonByText(text));
    assert(document.body.textContent.includes('必须更新到 v1.2.0'));
  };
  document.querySelector('.overlay').click();
  document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
  assertLocked();
  if (cached) {
    assert.equal(countCmd('host_capabilities'), 1);
    assert.equal(countCmd('netease_account'), 0);
    await wait(() => buttonByText('检查更新'), '离线重试');
    nextCheckHandler = () => ({ status: 'up-to-date', requiredVersion: null });
    buttonByText('检查更新').click();
    await wait(() => document.querySelector('audio'), '新版签名策略撤销限制');
    await wait(() => countCmd('netease_account'), '恢复账号初始化');
    await wait(() => document.querySelector('.provider-switch'), '恢复播放器');
    return;
  }
  assert.equal(countCmd('app_update_download'), 0);
  downloadHandler = async () => { throw Object.assign(Error('下载失败'), {code:'network'}); };
  buttonByText('下载更新').click();
  const retry = await wait(() => buttonByText('切换至国内加速镜像并重试'), '下载失败可换源');
  assertLocked();
  retry.click();
  await wait(() => buttonByText('下载更新'), '换源后可重新下载');
  let finish;
  downloadHandler = () => new Promise(resolve => { finish = resolve; });
  buttonByText('下载更新').click();
  await wait(() => document.querySelector('.nr-update-progress'), '下载中');
  assertLocked();
  finish({status:'ready', version:'1.2.0', totalBytes:120});
  const install = await wait(() => buttonByText('重启并安装'), '签名验证通过');
  assertLocked();
  assert.equal(countCmd('app_update_install'), 0);
  install.click();
  await wait(() => countCmd('app_update_install'), '安装确认');
  buttonByText('退出 Vesper').click();
  await wait(() => countCmd('app_update_exit'), '允许退出');
}

async function checkOrdinaryUpdate() {
  // 1. 启动检查只提示，用户操作前既不下载也不安装
  await wait(
    () =>
      countCmd('app_update_config_get') >= 1 &&
      countCmd('app_update_check') >= 1 &&
      listeners.has('vesper:app-update-progress'),
    '启动静默检查完成'
  );
  await new Promise(r => setTimeout(r, 40));
  const notice = await wait(() => document.querySelector('.nr-update-dialog'), '启动时通报补丁版');
  assert.equal(notice.querySelector('h2').textContent, 'Vesper v1.1.1');
  assert.equal(notice.querySelector('time').textContent, '2026-11-26');
  assert(!notice.querySelector('.notice-body').textContent.includes('1.1.1'));
  assert(notice.textContent.includes('当前 v1.1.0'));
  assert(buttonByText('下载更新'));
  assert(notice.textContent.includes('修复桌面歌词拖动边缘闪烁'));
  assert(!notice.textContent.includes('[patch]'));
  assert.equal(countCmd('app_update_download'), 0, '提示不会开始下载');
  assert.equal(countCmd('app_update_install'), 0, '提示不会开始安装');
  assert(!notice.querySelector('.nr-update-pref-row, .nr-update-mirror-input'));
  buttonByText('稍后再说').click();
  await wait(() => !document.querySelector('.nr-update-dialog'), '关闭通报不阻塞使用');

  const settingsDot = await wait(
    () => document.querySelector('.nr-top-settings-btn .lw-dot[data-on="true"]'),
    '齿轮暖琥珀点亮起'
  );
  assert(settingsDot, 'Patch 更新应点亮设置图标提示点');

  document.querySelector('.nr-top-settings-btn').click();
  await wait(() => document.querySelector('.nr-settings-page'), '打开独立设置页');
  [...document.querySelectorAll('button')].find(x => x.textContent.includes('更新与关于')).click();
  await wait(() => document.querySelector('.nr-settings-page')?.textContent.includes('v1.1.1'), '设置页显示新版本 v1.1.1');

  // 2. 验证双源切换、自定义镜像校验与错误一键切源重试
  buttonByText('国内加速镜像').click();
  await wait(
    () =>
      calls.some(c => c.cmd === 'app_update_config_set' && c.args?.source === 'mirror') &&
      document.querySelector('.nr-update-source-tag')?.textContent.includes('国内加速镜像'),
    '切换至国内加速镜像'
  );

  const mirrorInput = await wait(() => document.querySelector('.nr-update-mirror-input'), '显示镜像输入框');
  const setInputValue = (input, val) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, val);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  setInputValue(mirrorInput, 'http://bad.example.com');
  buttonByText('保存镜像').click();
  await wait(() => document.body.textContent.includes('必须以 https:// 开头'), '拦截非 HTTPS 自定义镜像');

  setInputValue(mirrorInput, 'https://mirror.example.com');
  buttonByText('保存镜像').click();
  await wait(
    () => calls.some(c => c.cmd === 'app_update_config_set' && c.args?.customMirror === 'https://mirror.example.com/'),
    '保存合法自定义镜像'
  );

  // 模拟跳过 Patch 版本，验证设置灯熄灭
  const skipBtn = await wait(() => {
    const b = buttonByText('跳过此版本');
    return b && !b.disabled ? b : null;
  }, '跳过按钮恢复可点击');
  skipBtn.click();
  await wait(
    () => document.querySelector('.nr-top-settings-btn .lw-dot[data-on="false"]'),
    '跳过版本后设置灯熄灭'
  );

  // 3. 验证网络错误一键切源重试 & Feature 版本推送流程
  nextCheckHandler = async ({ source }) => {
    if (source === 'mirror') {
      throw { code: 'network', message: '无法连接加速镜像' };
    }
    return {
      status: 'available',
      currentVersion: '1.1.0',
      version: '1.2.0',
      pubDate: '2026-11-26T09:00:00Z',
      notes: '[feature]\n## 更新亮点\n- 支持客户端双通道在线更新',
      updateKind: 'feature',
      source,
      skipped: false,
    };
  };

  buttonByText('检查更新').click();
  const retryAltBtn = await wait(() => buttonByText('切换至GitHub 直连并重试'), '显示一键切源重试按钮');
  retryAltBtn.click();
  await wait(
    () =>
      document.querySelector('.nr-update-ver')?.textContent.includes('v1.1.0 → v1.2.0') &&
      document.body.textContent.includes('支持客户端双通道在线更新'),
    '切源重试拿到 Feature 新版本'
  );

  // 4. 点击立即更新 -> 后台进度推送 -> 完成后点击重启并安装
  let resolveDownload;
  downloadHandler = async () => {
    const emitProgress = listeners.get('vesper:app-update-progress');
    emitProgress?.({
      payload: {
        version: '1.2.0',
        downloadedBytes: 6 * 1024 * 1024,
        totalBytes: 12 * 1024 * 1024,
        percent: 50,
      },
    });
    await new Promise(resolve => {
      resolveDownload = resolve;
    });
    emitProgress?.({
      payload: {
        version: '1.2.0',
        downloadedBytes: 12 * 1024 * 1024,
        totalBytes: 12 * 1024 * 1024,
        percent: 100,
      },
    });
    return { status: 'ready', version: '1.2.0', totalBytes: 12 * 1024 * 1024 };
  };

  buttonByText('立即更新').click();
  await wait(() => document.querySelector('.nr-update-progress')?.textContent.includes('50%'), '显示下载进度 50%');

  resolveDownload();
  const installBtn = await wait(() => buttonByText('重启并安装'), '出现重启并安装按钮');
  assert.equal(countCmd('app_update_download'), 1);
  assert.equal(countCmd('app_update_install'), 0, '下载完成后仍需确认安装');
  installBtn.click();
  await wait(() => countCmd('app_update_install') === 1, '调用 app_update_install 完成安装触发');

  console.log(`通过：${macos ? 'macOS' : 'Windows'} 补丁更新通报、切源与镜像校验、下载和安装分别确认`);
}

try {
  if (required || cached) {
    await checkRequirement();
    console.log(cached ? '通过：离线强制更新、撤销后恢复启动' : '通过：关闭普通更新仍强制升级、下载失败换源和重启确认');
  } else {
    await checkOrdinaryUpdate();
  }
} finally {
  delete globalThis.window.__VESPER_UPDATER_DELAY_MS__;
  dom.window.close();
}
