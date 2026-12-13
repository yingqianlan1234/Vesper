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
let accountId = 1;
let reportAllowed = false;
const reports = () => calls.filter(call => call.cmd === 'netease_listening_report');
const permit = id => String(id).padStart(32, 'a');
window.__TAURI_INTERNALS__ = {
  async invoke(cmd, args) {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'host_capabilities': return { qqMusic: false, neteaseListeningReport: true };
      case 'netease_account': return { profile: accountId ? {userId: accountId, nickname: '合成账号'} : null };
      case 'netease_playlists': return { playlist: [], more: false };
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
        reportAllowed = args.enabled;
        return null;
      case 'netease_listening_report':
        assert.equal(reportAllowed, true);
        assert.equal(args.accountId, String(accountId));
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
    build: { outDir: temp, emptyOutDir: false, rollupOptions: { input: resolve('src/main.jsx') } },
  });
  await import(pathToFileURL(join(temp, built.output.find(x => x.type === 'chunk' && x.isEntry).fileName)));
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
  assert.deepEqual(reports()[0].args, { accountId: '1', permit: permit(4), seconds: 35, ended: true });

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
  console.log('通过：默认关、跳过开启前的歌、有效 35 秒、试听排除、退出后不上报（模拟 IPC）');
} finally {
  delete globalThis.__listeningTestTracker;
  delete globalThis.__listeningTestNow;
  delete globalThis.isTauri;
  dom.window.close();
  if (resolve(temp).startsWith(resolve(tmpdir(), 'listening-ui-test-'))) await rm(temp, { recursive: true, force: true });
}
