// Exercise the actual application entry with synthetic IPC only. No native vault or QQ traffic.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.isTauri = true;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const key of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[key] = window[key];
let plays = 0, pauses = 0;
window.HTMLMediaElement.prototype.pause = () => { pauses++; };
window.HTMLMediaElement.prototype.load = () => {};
window.HTMLMediaElement.prototype.play = async function () {
  plays++;
  for (const name of ['loadedmetadata', 'play', 'playing']) this.dispatchEvent(new Event(name));
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const wait = async (predicate, label) => {
  for (let i = 0; i < 300; ++i) {
    if (predicate()) return;
    await sleep(10);
  }
  assert.fail(label + ': ' + document.body.textContent.slice(0, 400));
};
const button = name => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === name);
const refresh = () => document.querySelector('.account-refresh');
const profile = userId => ({ profile: { userId, nickname: '合成' + userId } });
const fail = code => () => { throw { code, message: '模拟错误' }; };
let answer = fail('network');
let nextUser = '200';
let reads = 0, logouts = 0, opened = 0, netReads = 0;
window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
  switch (cmd) {
    case 'host_capabilities': return { qqMusic: true };
    case 'playback_state_load': return args?.provider === 'last'
      ? { status: 'ok', provider: 'qqmusic' } : { status: 'empty' };
    case 'netease_account': netReads++; return { profile: null };
    case 'qq_web_account': reads++; return answer();
    case 'qq_web_playlists': return { playlist: [{ id: '1', name: '合成歌单' }] };
    case 'qq_web_playlist_tracks': return {
      songs: ['A', 'B'].map(id => ({ id, name: '合成曲' + id, artists: [], album: {} })),
      hasMore: false,
    };
    case 'qq_web_lyric': return { lrc: { lyric: '' } };
    case 'qq_web_resolve': return { data: [{ code: 200, url: 'vespermedia://localhost/' + args.mid }] };
    case 'playback_state_save': return { saved: true };
    case 'qq_web_login_open': opened++; return { opened: true };
    case 'qq_web_login_complete': return profile(nextUser);
    case 'qq_web_login_cancel': return { cancelled: true };
    case 'qq_web_logout': logouts++; return { localCleared: true, remoteRevoked: false };
    default: throw Error('unexpected IPC ' + cmd);
  }
} };
const resume = () => {
  for (const type of ['online', 'focus', 'focus']) window.dispatchEvent(new Event(type));
};
try {
  const dir = join(process.cwd(), 'dist/assets');
  const entry = (await readdir(dir)).find(file => /^index-.*\.js$/.test(file));
  await import(pathToFileURL(join(dir, entry)).href);
  await wait(() => netReads && button('QQ 音乐'), '启动断网不阻塞网易云');
  let resolveRead;
  answer = () => new Promise(done => { resolveRead = done; });
  resume();
  await wait(() => resolveRead, '网络恢复后重试');
  resume();
  await sleep(30);
  assert.equal(reads, 2, '并发恢复只验证一次');
  resolveRead(profile('100'));
  button('QQ 音乐').click();
  await wait(() => button('合成100 · 刷新') && button('合成歌单'), '自动恢复原账号');
  assert.equal(opened + logouts, 0);
  assert.equal(netReads, 1);

  button('合成歌单').click();
  await wait(() => document.querySelector('.song'), '读取曲目');
  document.querySelector('.song').click();
  const audio = document.querySelector('audio');
  await wait(() => plays && audio.src.endsWith('/A'), '启动模拟播放');
  audio.currentTime = 20;
  const audioBefore = () => [plays, pauses, audio.src, audio.currentTime];
  const playing = audioBefore();
  answer = fail('auth');
  refresh().click();
  await wait(() => button('重新授权'), '资料验证被拒时可直接重新授权');
  assert(!button('合成歌单') && !button('合成100 · 刷新') && !button('私人 FM'));
  assert.deepEqual(audioBefore(), playing);
  answer = () => profile('100');
  refresh().click();
  await wait(() => button('合成100 · 刷新') && button('合成歌单'), '同号重试成功');
  assert.deepEqual(audioBefore(), playing, '未确认过期不能清队列或重新起播');
  assert.equal(document.querySelectorAll('.song').length, 2);
  document.querySelector('[aria-label="下一首"]').click();
  await wait(() => audio.src.endsWith('/B'), '同号恢复后仍能按原队列切歌');

  answer = fail('auth');
  refresh().click();
  await wait(() => button('重新授权'), '再次拒绝后可换号');
  button('重新授权').click();
  await wait(() => button('已完成 QQ 授权'), '进入原授权流程');
  button('已完成 QQ 授权').click();
  await wait(() => button('合成200 · 刷新') && !button('退出')?.disabled, '换号后恢复');
  assert.equal(opened, 1);
  assert.equal(logouts, 0);
  assert.equal(audio.getAttribute('src'), null, '已确认换号才清空上一账号播放');

  const scheduled = [];
  const originalTimer = window.setTimeout;
  window.setTimeout = (cb, ms, ...args) => {
    if (ms !== 2000 && ms !== 10000) return originalTimer(cb, ms, ...args);
    scheduled.push({ cb, ms });
    return -scheduled.length;
  };
  const beforeRetry = reads;
  answer = fail('timeout');
  refresh().click();
  await wait(() => scheduled.length === 1 && button('暂未验证 · 刷新'), '超时重试');
  assert.equal(scheduled[0].ms, 2000);
  scheduled[0].cb();
  await wait(() => scheduled.length === 2, '第二次延迟重试');
  assert.equal(scheduled[1].ms, 10000);
  scheduled[1].cb();
  await wait(() => button('重新授权'), '重试用尽后保留手动入口');
  await sleep(30);
  assert.equal(scheduled.length, 2);
  assert.equal(reads, beforeRetry + 3);
  window.setTimeout = originalTimer;

  resolveRead = null;
  answer = () => new Promise(done => { resolveRead = done; });
  resume();
  await wait(() => resolveRead, '网络恢复时仍可重试');
  nextUser = '300';
  button('重新授权').click();
  await wait(() => button('已完成 QQ 授权'), '验证期间允许换号');
  button('已完成 QQ 授权').click();
  await wait(() => button('合成300 · 刷新') && !refresh().disabled, '新账号登录');
  resolveRead(profile('200'));
  await sleep(40);
  assert(button('合成300 · 刷新') && !button('合成200 · 刷新'), '旧验证不得覆盖新账号');

  answer = () => ({ profile: {} });
  refresh().click();
  await wait(() => !refresh()?.disabled && !button('重新授权') &&
    document.body.textContent.includes('暂时无法验证'), '资料异常不当成过期');
  assert(!button('QQ / 微信登录') && !document.body.textContent.includes('已过期'));
  resolveRead = null;
  answer = () => new Promise(done => { resolveRead = done; });
  window.dispatchEvent(new Event('focus'));
  await wait(() => resolveRead, '重新验证已开始');
  const beforeLogout = reads;
  const exit = button('退出') ?? button('退出本机账号');
  assert(exit && !exit.disabled, '后台验证期间允许退出');
  exit.click();
  await wait(() => button('QQ / 微信登录'), '本机退出成功');
  resolveRead(profile('300'));
  resume();
  await sleep(80);
  assert.equal(reads, beforeLogout);
  assert.equal(logouts, 1);
  assert(button('QQ / 微信登录') && !button('合成300 · 刷新'));
  console.log('通过：QQ 冷启动恢复、并发去重、有界重试、同号续播、重新授权、异常资料与迟到验证隔离');
} finally {
  dom.window.close();
}
