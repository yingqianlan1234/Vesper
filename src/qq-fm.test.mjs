import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { restoreQqPlaybackState } from './playback-state.js';

const temp = await mkdtemp(join(tmpdir(), 'vesper-qq-fm-'));
const snapshots = {};
const qqRequests = [];
const calls = [];
let last = 'netease';
let profile = null;
let nextUser = '123';
let neteaseRequests = 0;
let finishLogout;
let dom;
let played = [];

const qqTrack = id => ({ id, name: '合成 QQ ' + id, mediaMid: 'M' + id, duration: 120000 });
const qqTracks = (...ids) => ({ items: ids.map(qqTrack) });
const neteaseTracks = { items: [1, 2, 3, 4].map(id => ({ id, name: '合成网易 FM ' + id })) };
const wait = async (predicate, description) => {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await new Promise(done => setTimeout(done, 10));
  }
  assert.fail('等待超时 ' + description + '\n' + JSON.stringify({ current: current(), played, calls, text: document.body.textContent.slice(0, 450) }));
};
const button = name => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === name);
const audio = () => document.querySelector('audio');
const current = () => document.querySelector('.app[data-view=stage] .nr-stage-heading h1, .app[data-view=library] .nr-current-trigger .nr-current-copy b')?.textContent;
const platform = async name => {
  button(name).click();
  await wait(() => button(name)?.getAttribute('aria-pressed') === 'true', name);
};
const openLibrary = async () => {
  button('返回曲库').click();
  await wait(() => document.querySelector('.app')?.dataset.view === 'library', '返回曲库');
};
const openFm = async () => {
  button('私人 FM').click();
  await wait(() => document.querySelector('.app')?.dataset.view === 'stage', '打开 FM');
};
const loginQq = async () => {
  button('扫码登录 QQ 音乐').click();
  await wait(() => button('检查登录状态'), '打开 QQ 授权');
  button('检查登录状态').click();
  await wait(() => button(`合成 QQ ${nextUser} · 刷新`) && !button('退出')?.disabled, 'QQ 授权完成');
};
const end = () => audio().dispatchEvent(new Event('ended'));

const invoke = async (command, args) => {
  calls.push(command);
  switch (command) {
    case 'host_capabilities': return { qqMusic: true };
    case 'playback_state_load': {
      const provider = args?.provider ?? 'netease';
      if (provider === 'last') return { status: 'ok', provider: last };
      return snapshots[provider] ? { status: 'ok', state: snapshots[provider] } : { status: 'empty' };
    }
    case 'playback_state_save':
      snapshots[args.state.provider] = structuredClone(args.state);
      if (args.markCurrent) last = args.state.provider;
      return { saved: true };
    case 'netease_account': return { profile: { userId: 456, nickname: '合成网易账号' } };
    case 'netease_playlists': return { playlist: [], more: false };
    case 'netease_recent_add': return { saved: true };
    case 'netease_likelist': return { code: 200, ids: [] };
    case 'netease_private_fm': neteaseRequests++; return neteaseTracks;
    case 'netease_url': return { data: [{ code: 200, url: 'https://example.invalid/net/' + args.id }] };
    case 'qq_web_account': return { profile };
    case 'qq_web_login_open': return { opened: true };
    case 'qq_web_login_complete':
      profile = { userId: nextUser, nickname: '合成 QQ ' + nextUser };
      return { profile };
    case 'qq_web_logout': return new Promise(resolveLogout => {
      finishLogout = () => {
        profile = null;
        resolveLogout({ localCleared: true, remoteRevoked: false });
      };
    });
    case 'qq_web_playlists': return { playlist: [], more: null };
    case 'qq_daily_songs': return qqTracks('DAILY');
    case 'qq_private_fm': return new Promise((resolveFm, reject) => {
      qqRequests.push({ ...args, resolve: resolveFm, reject });
    });
    case 'qq_web_resolve':
      if (args.mid === 'BAD') throw { code: 'upstream', message: 'QQ 播放受版权限制（104003）' };
      return { data: [{ code: 200, url: 'vespermedia://localhost/' + args.mid, level: 'standard' }] };
    case 'qq_web_lyric':
    case 'netease_lyric': return { lrc: { lyric: '' } };
    default: throw Error('unexpected IPC ' + command);
  }
};

try {
  const built = await build({
    configFile: false, logLevel: 'error', plugins: [react()],
    build: { outDir: temp, emptyOutDir: false, rollupOptions: { input: resolve('src/main.jsx'), output: { codeSplitting: false } } },
  });
  const entry = pathToFileURL(join(temp, built.output.find(item => item.type === 'chunk' && item.isEntry).fileName)).href;
  const mount = async phase => {
    dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
    globalThis.isTauri = true;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
    for (const name of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[name] = dom.window[name];
    window.__TAURI_INTERNALS__ = { invoke };
    dom.window.HTMLMediaElement.prototype.load = function () {};
    dom.window.HTMLMediaElement.prototype.pause = function () { this.dispatchEvent(new Event('pause')); };
    dom.window.HTMLMediaElement.prototype.play = function () {
      played.push(this.getAttribute('src'));
      for (const event of ['loadedmetadata', 'play', 'playing']) this.dispatchEvent(new Event(event));
      return Promise.resolve();
    };
    await import(entry + '?' + phase);
  };

  await mount('initial');
  await wait(() => button('私人 FM'), '网易 FM 入口');
  const netStart = calls.length;
  await openFm();
  await wait(() => current() === '合成网易 FM 1', '网易 FM 起播');
  assert(calls.slice(netStart).includes('netease_private_fm'));
  assert(!calls.slice(netStart).includes('qq_private_fm'));
  assert(document.querySelector('.nr-stage-actions [aria-label="私人 FM 不喜欢并跳过"]'));
  await openLibrary();
  await platform('QQ 音乐');
  await wait(() => button('私人 FM'), 'QQ 账号状态已确认');
  assert(!button('私人 FM').classList.contains('is-active'));
  button('私人 FM').click();
  await wait(() => document.body.textContent.includes('请先登录 QQ 音乐后再开启私人 FM'), '未登录引导');
  assert.equal(qqRequests.length, 0);
  await loginQq();
  button('发现音乐').click();
  await wait(() => document.querySelector('.home-daily button:enabled'), '打开每日推荐');
  document.querySelector('.home-daily button:enabled').click();
  await wait(() => audio().src.endsWith('/DAILY'), '播放每日推荐');
  await wait(() => snapshots.qqmusic?.queue?.tracks[0]?.id === 'DAILY', '保存普通队列');

  const qqStart = calls.length;
  await openFm();
  await wait(() => qqRequests.length === 1, 'QQ FM 首次请求');
  assert.equal(qqRequests[0].firstPlay, true);
  qqRequests[0].resolve(qqTracks('A', 'B', 'C'));
  await wait(() => audio().src.endsWith('/A') && qqRequests.length === 2, '到队尾前自动续取');
  assert(calls.slice(qqStart).includes('qq_private_fm'));
  assert(calls.slice(qqStart).includes('qq_web_resolve'));
  assert(!calls.slice(qqStart).includes('netease_private_fm'));
  assert.equal(document.querySelector('.nr-wave-caption .lw-source-tag').textContent, 'QQ 音乐');
  assert.equal(qqRequests[1].firstPlay, false);
  assert(!document.querySelector('[aria-label="私人 FM 不喜欢并跳过"]'));
  end();
  await wait(() => audio().src.endsWith('/B'), '播放第二首');
  end();
  await wait(() => audio().src.endsWith('/C'), '播放第三首');
  end();
  assert(audio().src.endsWith('/C'));
  qqRequests[1].reject(Error('合成续取失败'));
  await wait(() => button('重试私人 FM'), '显示续取错误');
  button('重试私人 FM').click();
  await wait(() => qqRequests.length === 3, '重试续取');
  assert.equal(qqRequests[2].firstPlay, false);
  qqRequests[2].resolve(qqTracks('C', 'BAD', 'D', 'D', 'E', 'F', 'G'));
  await wait(() => audio().src.endsWith('/D'), '重试后从队尾续播');
  await wait(() => snapshots.qqmusic?.fmQueue?.index === 4, '保存去重后的 FM');
  await wait(() => document.querySelector('.nr-playback-status')?.textContent === '已跳过 1 首无法播放的歌曲', '续取后跳过无版权曲目');
  assert.deepEqual(snapshots.qqmusic.fmQueue.tracks.map(track => track.id), ['A','B','C','BAD','D','E','F','G']);
  const restoredFm = restoreQqPlaybackState(snapshots.qqmusic, '123').fmQueue;
  assert(restoredFm.tracks.every(track => track.provider === 'qqmusic'));

  await openLibrary();
  assert(button('私人 FM').classList.contains('is-active'));
  await platform('网易云');
  assert(!button('私人 FM').classList.contains('is-active'));
  await openFm();
  await wait(() => audio().src.endsWith('/net/1'), '切回已有网易 FM');
  assert.equal(neteaseRequests, 1);
  await openLibrary();
  await platform('QQ 音乐');
  button('发现音乐').click();
  await wait(() => calls.filter(command => command === 'qq_daily_songs').length === 2 && document.querySelector('.home-daily button:enabled'), '返回 QQ 普通队列');
  document.querySelector('.home-daily button:enabled').click();
  await wait(() => snapshots.qqmusic?.currentKind !== 'fm' && audio().src.endsWith('/DAILY'), '保存普通播放游标');
  assert.deepEqual(snapshots.qqmusic.fmQueue.tracks.map(track => track.id), ['A','B','C','BAD','D','E','F','G']);
  await openFm();
  await wait(() => audio().src.endsWith('/D'), '回到 QQ FM 游标');
  audio().currentTime = 18;
  window.dispatchEvent(new Event('pagehide'));
  await wait(() => snapshots.qqmusic?.currentKind === 'fm' && snapshots.qqmusic.position === 18, '保存重启进度');

  assert.equal(snapshots.netease?.fmQueue?.tracks.length,4);
  dom.window.close();
  played = [];
  await mount('restart');
  await wait(() => current() === '合成 QQ D', '重启恢复 FM 标题');
  await wait(() => button('合成网易账号 · 刷新') && !button('退出')?.disabled, '等待后台网易账号恢复');
  assert.equal(played.length, 0);
  assert.equal(qqRequests.length, 3);
  document.querySelector('.play-toggle').click();
  await wait(() => played.at(-1)?.endsWith('/D'), '主动继续 FM');
  assert.equal(audio().currentTime, 18);
  end();
  await wait(() => audio().src.endsWith('/E') && qqRequests.length === 4, '恢复后续取');
  assert.equal(qqRequests[3].firstPlay, false);

  await platform('网易云');
  await openFm();
  await wait(() => audio().src.endsWith('/net/1'), '重启后网易 FM 仍可独立恢复');
  await openLibrary();
  await platform('QQ 音乐');
  button('退出').click();
  await wait(() => finishLogout, 'QQ 退出等待');
  const savedBeforeLogout = snapshots.qqmusic;
  const previousNetState = snapshots.netease;
  qqRequests[3].resolve(qqTracks('STALE'));
  await new Promise(done => setTimeout(done, 30));
  window.dispatchEvent(new Event('pagehide'));
  await wait(() => snapshots.netease !== previousNetState, '退出期间仍能保存网易 FM');
  assert.equal(snapshots.qqmusic, savedBeforeLogout);
  assert(audio().src.endsWith('/net/1'));
  assert(!JSON.stringify(snapshots).includes('STALE'));
  finishLogout();
  await wait(() => button('扫码登录 QQ 音乐'), '退出 QQ');
  assert(audio().src.endsWith('/net/1'));
  nextUser = '124';
  await loginQq();
  const switchStart = calls.length;
  await openFm();
  await wait(() => qqRequests.length === 5, '新 QQ 账号独立拉取');
  assert(audio().src.endsWith('/net/1'));
  assert.equal(document.querySelector('.nr-stage-heading h1').textContent, '私人 FM');
  assert.equal(document.querySelector('.nr-wave-caption .lw-source-tag').textContent, 'QQ 音乐');
  end();
  assert.equal(qqRequests[4].firstPlay, true);
  qqRequests[4].resolve(qqTracks('NEW1','NEW2','NEW3','NEW4'));
  await wait(() => snapshots.qqmusic?.accountId === '124' && audio().src.endsWith('/NEW1'), '新账号正常起播');
  assert.deepEqual(snapshots.qqmusic.fmQueue.tracks.map(track => track.id), ['NEW1','NEW2','NEW3','NEW4']);
  assert(calls.slice(switchStart).includes('qq_private_fm'));
  assert(!calls.slice(switchStart).includes('netease_private_fm'));
  assert.equal(neteaseRequests, 1);
  assert(!calls.includes('netease_logout'));
  assert.equal(document.querySelectorAll('audio').length, 1);
  console.log('通过：QQ 每日推荐 / 私人 FM 起播、续取去重、队尾等待、重试、双队列恢复和账号隔离');
} finally {
  dom?.window.close();
  await rm(temp, { recursive: true, force: true });
}
