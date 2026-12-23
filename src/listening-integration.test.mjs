import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const temp = await mkdtemp(join(tmpdir(), 'listening-ui-test-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.isTauri = true;
globalThis.__listeningTestNow = 0;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
for (const name of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[name] = dom.window[name];

const calls = [];
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
const preference = id => 'vesper.neteaseListening.v1.' + id;
let accountHold, playlistsHold, enableHold, reportHold, restoredQueue;
const ipcCount = name => calls.filter(call => call.cmd === name).length;
let accountId = 1;
let reportAllowed = false;
let rejectReport = false;
const events = () => calls.filter(call => call.cmd === 'netease_listening_report');
const reports = () => events().filter(call => call.args.action === 'play');
const enables = () => calls.filter(call => call.cmd === 'netease_listening_set' && call.args.enabled);
const permit = id => String(id).padStart(32, 'a');
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'host_capabilities': return { qqMusic: false, neteaseListeningReport: true };
      case 'netease_account':
        await accountHold?.promise;
        return { profile: accountId ? {userId: accountId, nickname: '合成账号'} : null };
      case 'playback_state_load':
        return args?.provider || !restoredQueue ? { status: 'empty' } : { status: 'ok', state: restoredQueue };
      case 'playback_state_save': return { saved: true };
      case 'netease_playlists':
        await playlistsHold?.promise;
        return { playlist: [], more: false };
      case 'netease_private_fm':
        return { items: Array.from({length:8}, (_, i) => ({id:i + 3,name:'合成歌曲' + i,duration:240000})) };
      case 'netease_url': return { data: [{
        id: args.id, code: 200, url: 'https://example.invalid/audio/' + args.id,
        ...(reportAllowed && accountId ? { listeningPermit: permit(args.id) } : {}),
        ...(args.id === 5 ? {freeTrialInfo:{start:20, end:65}} : {}),
      }] };
      case 'netease_lyric': return { lrc: { lyric: '' } };
      case 'netease_listening_set':
        assert.equal(args.accountId, String(accountId));
        if (args.enabled) await enableHold?.promise;
        reportAllowed = args.enabled;
        return null;
      case 'netease_listening_report':
        assert.equal(reportAllowed, true);
        assert.equal(args.accountId, String(accountId));
        if (args.action === 'startplay') return null;
        await reportHold?.promise;
        if (rejectReport) {
          // The native rejection closes only the original account's gate.
          if (args.accountId === String(accountId)) reportAllowed = false;
          throw { code: rejectReport === 'auth' ? 'auth' : 'permission' };
        }
        return null;
      case 'netease_logout':
        accountId = null;
        reportAllowed = false;
        return {localCleared:true,remoteRevoked:false};
      default: throw Error('unexpected ' + cmd);
    }
  },
};

let paused = true;
let seeking = false;
let readyState = 4;
const media = dom.window.HTMLMediaElement.prototype;
Object.defineProperties(media, {
  paused: { configurable: true, get() { return paused; } },
  seeking: { configurable: true, get() { return seeking; } },
  readyState: { configurable: true, get() { return readyState; } },
});
media.play = function() {
  paused = false;
  this.dispatchEvent(new Event('loadedmetadata'));
  this.dispatchEvent(new Event('play'));
  this.dispatchEvent(new Event('playing'));
  return Promise.resolve();
};
media.pause = function() { paused = true; this.dispatchEvent(new Event('pause')); };
media.load = function() { this.currentTime = 0; };

const wait = async (fn, label) => {
  for (let i = 0; i < 300; i++) {
    const result = fn();
    if (result) return result;
    await new Promise(r => setTimeout(r, 10));
  }
  throw Error(label + ': ' + JSON.stringify({
    calls, tracker: globalThis.__listeningTestTracker?.session,
    body: document.body.textContent,
  }));
};
const button = text => [...document.querySelectorAll('button')].find(x => x.textContent.trim() === text);
const toggle = () => document.querySelector('[aria-label="网易云播放记录同步（实验）"]');
const audio = () => document.querySelector('audio');
const tick = (seconds, advance = seconds) => {
  globalThis.__listeningTestNow += 1000 * seconds;
  audio().currentTime += advance;
  audio().dispatchEvent(new Event('timeupdate'));
};
const playSeconds = seconds => { for (let i = 0; i < seconds; i++) tick(1); };
const dispatch = event => audio().dispatchEvent(new Event(event));
const openSettings = async () => {
  document.querySelector('.nr-top-settings-btn').click();
  (await wait(() => button('播放与听感'), '打开设置')).click();
  return wait(toggle, '找到同步开关');
};
const closeSettings = async () => {
  window.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Escape'}));
  await wait(() => !document.querySelector('.nr-settings-page'), '回到曲库');
};

const original = resolve('src/listening.js').replaceAll('\\', '/');
const virtual = '\0listening-test-proxy';
try {
  const built = await build({
    configFile: false, logLevel: 'error',
    plugins: [react(), {
      name: 'listening-test-proxy',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === './listening.js' && importer?.replaceAll('\\','/').endsWith('/src/main.jsx')) return virtual;
      },
      transform(code, id) {
        if (id.replaceAll('\\', '/').endsWith('/src/main.jsx')) {
          return code.replace("createRoot(document.getElementById('root')).render(",
            "(globalThis.__listeningTestRoot = createRoot(document.getElementById('root'))).render(")
            .replace('void start();', 'export { start };');
        }
      },
      load(id) {
        if (id !== virtual) return;
        return `import {ListeningTracker as Base} from ${JSON.stringify(original)};
          export class ListeningTracker extends Base {
            constructor(){super();globalThis.__listeningTestTracker=this;}
            resume(position, now, rate){super.resume(position,globalThis.__listeningTestNow,rate);}
            progress(position, now, rate){super.progress(position,globalThis.__listeningTestNow,rate);}
          }`;
      },
    }],
    build: { outDir: temp, emptyOutDir: false, rollupOptions: {
      input: resolve('src/main.jsx'), preserveEntrySignatures: 'strict',
    } },
  });
  const entry = pathToFileURL(join(temp, built.output.find(x => x.type === 'chunk' && x.isEntry).fileName)).href;
  const { start } = await import(entry);
  await start();
  await wait(() => button('私人 FM') && button('退出'), '等待加载合成账号');
  const tracker = globalThis.__listeningTestTracker;
  tracker.setDiagnosticsEnabled(true);

  assert.equal((await openSettings()).getAttribute('aria-pressed'), 'false');
  await closeSettings();
  button('私人 FM').click();
  await wait(() => tracker.session?.trackId === 3 && tracker.session.running, '播放第一首');
  assert.equal(tracker.session.source, 'fm');
  dispatch('stalled');
  assert.equal(tracker.session.running, true);
  readyState = 2;
  dispatch('stalled');
  assert.equal(tracker.session.running, false);
  assert.equal(tracker.diagnosticSnapshot().buffering, 1);
  readyState = 4;
  dispatch('playing');
  dispatch('waiting');
  assert.equal(tracker.diagnosticSnapshot().buffering, 2);
  dispatch('playing');
  seeking = true;
  dispatch('seeking');
  assert.equal(tracker.diagnosticSnapshot().seeks, 1);
  seeking = false;
  paused = true;
  dispatch('pause');
  assert.equal(tracker.diagnosticSnapshot().pauses, 1);
  const diag = JSON.stringify(tracker.diagnosticSnapshot());
  for (const item of ['合成账号', '合成歌曲', 'example.invalid']) assert(!diag.includes(item));

  (await openSettings()).click();
  await wait(() => toggle()?.getAttribute('aria-pressed') === 'true', '明确打开同步');
  assert.equal(tracker.session.reportEligible, false, '不能补发开启前的歌曲');
  await closeSettings();
  await audio().play();
  playSeconds(35);
  dispatch('ended');
  await wait(() => tracker.session?.trackId === 4 && tracker.session.running, '自动下一首');
  assert.equal(reports().length, 0);

  playSeconds(15);
  paused = true;
  dispatch('pause');
  tick(90, 0);
  paused = false;
  dispatch('playing');
  seeking = true;
  dispatch('seeking');
  tick(1, 40);
  seeking = false;
  dispatch('seeked');
  playSeconds(20);
  dispatch('ended');
  await wait(() => reports().length === 1, '上报真实秒数');
  assert.deepEqual(events()[0].args, { action: 'startplay', sourceId: null, accountId: '1', permit: permit(4) });
  assert.deepEqual(reports()[0].args, { action: 'play', accountId: '1', permit: permit(4), seconds: 35, ended: true });

  await wait(() => tracker.session?.trackId === 5 && tracker.session.running, '试听曲目');
  playSeconds(35);
  dispatch('ended');
  await wait(() => tracker.session?.trackId === 6 && tracker.session.running, '试听下一首');
  assert.equal(reports().length, 1, '试听不上报');
  playSeconds(35);
  button('退出').click();
  await wait(() => !tracker.session && accountId === null, '退出后销毁会话');
  dispatch('ended');
  assert.equal(reports().length, 1, '退出不能补报');
  assert((await openSettings()).disabled);

  const restartAs = async (user, expected) => {
    const before = enables().length;
    const stored = Object.keys(window.localStorage)
      .filter(key => key.startsWith('vesper.neteaseListening.'))
      .map(key => [key, window.localStorage.getItem(key)]);
    globalThis.__listeningTestRoot.unmount();
    accountId = user;
    reportAllowed = false;
    paused = true;
    window.localStorage.clear();
    for (const [key, value] of stored) window.localStorage.setItem(key, value);
    await start();
    await wait(() => user ? button('退出') : calls.at(-1)?.cmd === 'netease_account', '等待重启后的账号状态');
    if (expected) await wait(() => enables().length === before + 1, '不用打开设置也会恢复同步');
    const control = await openSettings();
    await wait(() => control.getAttribute('aria-pressed') === String(expected) && control.disabled === !user,
      '等待重启后开关状态');
    assert.equal(enables().length, before + Number(expected));
    if (expected) assert.equal(enables().at(-1).args.accountId, String(user));
    assert.equal(reportAllowed, expected);
    return control;
  };
  await restartAs(null, false);
  await restartAs(2, false); // A different signed-in account must not inherit opt-in.
  (await restartAs(1, true)).click();
  await wait(() => toggle()?.getAttribute('aria-pressed') === 'false' && !reportAllowed, '显式关闭');
  await restartAs(1, false);
  toggle().click();
  await wait(() => reportAllowed && toggle()?.getAttribute('aria-pressed') === 'true', '重新同意');
  await closeSettings();
  button('私人 FM').click();
  await wait(() => globalThis.__listeningTestTracker.session?.running, '重开后真实播放');
  rejectReport = true;
  reportHold = deferred();
  playSeconds(35);
  dispatch('ended');
  await wait(() => reports().length === 2, '报告已经发送');
  const accountRequests = ipcCount('netease_account');
  accountHold = deferred();
  button('合成账号 · 刷新').click();
  await wait(() => ipcCount('netease_account') === accountRequests + 1, '仍在刷新同一账号');
  reportHold.resolve();
  await wait(() => window.localStorage.getItem(preference(1)) === null, '刷新期间的原账号拒绝清除本地同意');
  assert.equal(reportAllowed, false);
  assert.equal(globalThis.__listeningTestTracker.reportingAllowed, false);
  accountHold.resolve();
  accountHold = reportHold = null;
  await wait(() => button('合成账号 · 刷新'), '完成同账号刷新');
  assert.equal((await openSettings()).getAttribute('aria-pressed'), 'false');
  assert(document.body.textContent.includes('网易云拒绝了上报'));
  await restartAs(1, false);
  assert.equal(reports().length, 2, '拒绝不重发');

  rejectReport = 'auth';
  // A late response for account 1 must not disable account 2 or erase either preference.
  toggle().click();
  await wait(() => reportAllowed && toggle()?.getAttribute('aria-pressed') === 'true', '账号一重新同意');
  await closeSettings();
  button('私人 FM').click();
  await wait(() => globalThis.__listeningTestTracker.session?.running, '换号前真实播放');
  reportHold = deferred();
  playSeconds(34);
  dispatch('ended');
  await wait(() => reports().length === 3, '换号前发送');
  const gateCalls = enables().length;
  accountId = 2;
  reportAllowed = false;
  window.localStorage.setItem(preference(2), '1');
  button('合成账号 · 刷新').click();
  await wait(() => reportAllowed && enables().length === gateCalls + 1, '新账号自己的同意恢复');
  reportHold.resolve();
  reportHold = null;
  const afterSwitch = await openSettings();
  assert.equal(afterSwitch.getAttribute('aria-pressed'), 'true');
  assert.equal(reportAllowed, true);
  assert.equal(window.localStorage.getItem(preference(1)), '1');
  assert.equal(window.localStorage.getItem(preference(2)), '1');

  // Restart with a paused, owned queue and keep playlists unresolved until after play ends.
  const bootWithQueue = async () => {
    globalThis.__listeningTestRoot.unmount();
    accountId = 1;
    paused = true;
    reportAllowed = rejectReport = false;
    restoredQueue = {
      version: 1, provider: 'netease', accountId: '1',
      normalQueue: { tracks: [{ id: 21, name: '合成恢复歌曲', artists: [], album: '', duration: 120000 }], index: 0, source: 'playlist' },
      current: { kind: 'normal', index: 0, position: 17 }, mode: 'sequential', volume: .8, muted: false,
    };
    playlistsHold = deferred();
    enableHold = deferred();
    await start();
    await wait(() => document.querySelector('footer .current b')?.textContent === '合成恢复歌曲',
      '歌单慢时仍恢复暂停队列');
  };
  await bootWithQueue();
  assert(paused);
  const previousUrls = ipcCount('netease_url');
  document.querySelector('.play-toggle').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ipcCount('netease_url'), previousUrls, '首首歌等待正在恢复的明确同意');
  enableHold.resolve();
  await wait(() => globalThis.__listeningTestTracker.session?.running, '同意就绪后播放首首歌');
  assert.equal(globalThis.__listeningTestTracker.session.reportEligible, true);
  playSeconds(34);
  dispatch('ended');
  await wait(() => reports().length === 4, '歌单仍未完成时首首歌正常上报');
  assert.deepEqual(reports().at(-1).args, {action: 'play', accountId: '1', permit: permit(21), seconds: 34, ended: true});
  playlistsHold.resolve();

  // A hung gate must not hold music, nor retroactively enable a stream without a permit.
  await bootWithQueue();
  document.querySelector('.play-toggle').click();
  await wait(() => globalThis.__listeningTestTracker.session?.running, '同步超时不能阻塞音乐');
  assert.equal(globalThis.__listeningTestTracker.session.reportEligible, false);
  enableHold.resolve();
  await wait(() => reportAllowed, '迟到的开关打开');
  playSeconds(34);
  dispatch('ended');
  playlistsHold.resolve();
  assert.equal(reports().length, 4, '不补报未经许可的首首歌');
  console.log('通过：真实秒数、试听、退出与换号保护；刷新期间拒绝、首曲许可等待与超时不补报（模拟 IPC）');
} finally {
  globalThis.__listeningTestRoot?.unmount();
  delete globalThis.__listeningTestRoot;
  delete globalThis.__listeningTestTracker;
  delete globalThis.__listeningTestNow;
  delete globalThis.isTauri;
  dom.window.close();
  if (resolve(temp).startsWith(resolve(tmpdir(), 'listening-ui-test-'))) await rm(temp, { recursive: true, force: true });
}
