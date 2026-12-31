const activateSong = el => {
  const active = document.querySelector('.provider-switch button[aria-pressed="true"]');
  if (active?.textContent.trim() === '网易云') {
    el.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  } else {
    el.click();
  }
};

import { JSDOM } from 'jsdom';
import { mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { build, normalizePath } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const temp = await mkdtemp(join(tmpdir(), 'prism-recovery-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
let hidden = false;
Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
document.hasFocus = () => !hidden;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
for (const n of ['MutationObserver', 'HTMLElement', 'Event', 'KeyboardEvent', 'MouseEvent']) {
  globalThis[n] = dom.window[n];
}

globalThis.__VESPER_RECOVERY_TIMINGS__ = {
  intervalMs: 25,
  stallTimeoutMs: 80,
  seekStallTimeoutMs: 65,
  playStartTimeoutMs: 400,
  maxAttempts: 2,
  windowMs: 60000,
  minGapMs: 30,
  seekDebounceMs: 25,
};

let paused = true;
let duration = 220;
let readyState = 4;
let networkState = 1;
let mediaError = null;
let loadCount = 0;
let failNextPlay = false;
let deferMetadata = false;
let rejectPendingPlay;
let pendingQqResolve;

Object.defineProperty(dom.window.HTMLMediaElement.prototype, 'paused', {
  configurable: true,
  get() {
    return paused;
  },
});
Object.defineProperty(dom.window.HTMLMediaElement.prototype, 'duration', {
  configurable: true,
  get() {
    return duration;
  },
});
Object.defineProperty(dom.window.HTMLMediaElement.prototype, 'readyState', {
  configurable: true,
  get() {
    return readyState;
  },
});
Object.defineProperty(dom.window.HTMLMediaElement.prototype, 'networkState', {
  configurable: true,
  get() {
    return networkState;
  },
});
Object.defineProperty(dom.window.HTMLMediaElement.prototype, 'error', {
  configurable: true,
  get() {
    return mediaError;
  },
});

dom.window.HTMLMediaElement.prototype.load = function () {
  loadCount += 1;
  if (deferMetadata) {
    readyState = 0;
    this.currentTime = 0;
    this.dispatchEvent(new Event('timeupdate'));
  }
  mediaError = null;
  networkState = 1;
};

dom.window.HTMLMediaElement.prototype.play = function () {
  if (deferMetadata) {
    paused = false;
    return new Promise((_, reject) => { rejectPendingPlay = reject; });
  }
  if (failNextPlay) {
    failNextPlay = false;
    paused = true;
    readyState = 0;
    networkState = 3;
    mediaError = { code: 2 };
    this.dispatchEvent(new Event('error'));
    return Promise.reject(Error('synthetic media stream error'));
  }
  paused = false;
  readyState = 4;
  networkState = 1;
  mediaError = null;
  this.dispatchEvent(new Event('loadedmetadata'));
  this.dispatchEvent(new Event('play'));
  this.dispatchEvent(new Event('playing'));
  return Promise.resolve();
};

dom.window.HTMLMediaElement.prototype.pause = function () {
  paused = true;
  rejectPendingPlay?.(new DOMException('Paused', 'AbortError'));
  rejectPendingPlay = null;
  this.dispatchEvent(new Event('pause'));
};

let neteaseSeq = 0;
let neteaseOffline = false;
let qqSeq = 0;
let qqOffline = false;
let holdNeteaseResolve = null;
let hostTick;
globalThis.isTauri = true;

window.__TAURI_INTERNALS__ = {
  invoke: async cmd => {
    switch (cmd) {
      case 'host_capabilities':
        return { qqMusic: true, playbackWatch: true, closeBehavior: false, desktopLyric: false, globalShortcuts: false };
      case 'playback_watch_tick':
        return new Promise(resolve => { hostTick = resolve; });
      case 'playback_state_load':
        return { status: 'empty' };
      case 'playback_state_save':
        return { saved: true };
      case 'window_theme_sync':
        return null;
      case 'netease_account':
        return { profile: { userId: 10, nickname: '恢复测试账号' } };
      case 'netease_playlists':
        return { playlist: [], more: false };
      case 'netease_private_fm':
        return {
          items: [
            { id: 101, name: '网易甲', artists: [{ name: '歌手甲' }], album: {}, duration: 220000 },
            { id: 102, name: '网易乙', artists: [{ name: '歌手乙' }], album: {}, duration: 200000 },
          ],
        };
      case 'netease_url': {
        neteaseSeq += 1;
        if (neteaseOffline) throw Error('network unavailable');
        const seq = neteaseSeq;
        if (holdNeteaseResolve) {
          const waiter = holdNeteaseResolve;
          holdNeteaseResolve = null;
          await waiter.promise;
        }
        return { data: [{ code: 200, url: `https://example.invalid/netease-${seq}.mp3` }] };
      }
      case 'netease_lyric':
        return { lrc: { lyric: '[00:10.00]第一句\n[00:40.00]断点歌词' } };
      case 'qq_web_account':
        return { profile: { userId: 'qq-10', nickname: 'QQ恢复测试' } };
      case 'qq_web_playlists':
        return { playlist: [{ id: 'qq-pl-1', name: 'QQ测试歌单' }], more: null };
      case 'qq_web_playlist_tracks':
        return {
          songs: [{ id: 'QQMID1', name: 'QQ曲目一', artists: [{ name: '歌手丙' }], album: {}, duration: 240000 }],
          hasMore: false,
        };
      case 'qq_web_resolve': {
        qqSeq += 1;
        if (pendingQqResolve) return pendingQqResolve;
        if (qqOffline) throw Error('network unavailable');
        const handle = String(qqSeq % 10).repeat(40);
        return { data: [{ code: 200, url: `http://vespermedia.localhost/${handle}` }] };
      }
      case 'qq_web_lyric':
        return { lrc: { lyric: '' } };
      case 'qq_web_playback_diagnostic':
        return null;
      default:
        throw Error('unexpected IPC ' + cmd);
    }
  },
};

const wait = async (fn, label) => {
  for (let i = 0; i < 400; i++) {
    if (fn()) return;
    await sleep(10);
  }
  throw Error('等待超时: ' + label);
};

const button = t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t);
const nativeValueSetter = Object.getOwnPropertyDescriptor(
  dom.window.HTMLInputElement.prototype,
  'value'
).set;

const dragSliderTo = (slider, value) => {
  nativeValueSetter.call(slider, String(value));
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  slider.dispatchEvent(new Event('pointerup', { bubbles: true }));
};

try {
  const built = await build({
    configFile: false,
    logLevel: 'error',
    plugins: [react(), {
      name: 'expose-playback-for-test',
      enforce: 'pre',
      transform(code, id) {
        if (id === normalizePath(resolve('src/App.jsx'))) {
          return code.replace('playbackDepsRef.current = {', `
            window.testPlayback = { play, workRef, playbackDepsRef };
            playbackDepsRef.current = {
          `);
        }
      },
    }],
    build: { outDir: temp, emptyOutDir: false, rollupOptions: { input: resolve('src/main.jsx') } },
  });
  // 模拟音频不会自然前进。仅在指定步骤推进看门狗和退避时钟，DOM 轮询使用真实时间。
  const timings = globalThis.__VESPER_RECOVERY_TIMINGS__;
  mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() });
  await import(pathToFileURL(join(temp, built.output.find(x => x.type === 'chunk' && x.isEntry).fileName)));

  await wait(() => button('私人 FM'), '私人 FM 入口');
  button('私人 FM').click();
  const audio = document.querySelector('audio');
  await wait(() => audio?.src.endsWith('/netease-1.mp3'), '网易云首次起播');

  // 1. 网易云中途报错 -> 自动重载并从断点续播
  audio.currentTime = 42;
  audio.dispatchEvent(new Event('timeupdate'));
  const loadsBeforeError = loadCount;
  networkState = 3;
  mediaError = { code: 2 };
  paused = true;
  audio.dispatchEvent(new Event('error'));
  await wait(() => neteaseSeq >= 2 && audio.src.endsWith('/netease-2.mp3'), '网易云错误自动拉取新流');
  await wait(() => !paused && Math.abs(audio.currentTime - 42) < 0.01, '网易云从断点续播');
  assert(loadCount > loadsBeforeError, '自动重连必须调用 load() 重置流');
  assert.equal(document.querySelectorAll('audio').length, 1);

  // 2. 达到自动恢复上限后，用户拖动进度条与点击播放必须立即重连恢复
  mock.timers.tick(timings.minGapMs);
  failNextPlay = true;
  audio.dispatchEvent(new Event('error'));
  await wait(() => neteaseSeq === 3 && paused && mediaError && !failNextPlay, '第2次自动恢复播放失败');
  // 此时流仍坏且已达 2 次自动恢复上限，拖动进度条必须直接走手动恢复
  const slider = document.querySelector('input[aria-label="播放进度"]');
  assert(slider, '应存在播放进度滑块');
  dragSliderTo(slider, 95);
  await wait(() => neteaseSeq >= 4 && !paused, '坏流下拖动进度条重新拉流并续播');
  await wait(() => Math.abs(audio.currentTime - 95) < 0.01, '拖动进度条恢复到目标时间点');

  // 再次损坏并停播，点底栏播放按钮必须能恢复
  networkState = 3;
  mediaError = { code: 2 };
  paused = true;
  audio.dispatchEvent(new Event('error'));
  await wait(() => neteaseSeq === 5 && !paused && audio.src.endsWith('/netease-5.mp3'), '拖动后再次自动恢复');
  // 若自动恢复已触发并成功，这里显式模拟死流停播态后再测试点播放恢复
  failNextPlay = true;
  mock.timers.tick(timings.minGapMs);
  audio.dispatchEvent(new Event('error'));
  await wait(() => neteaseSeq === 6 && paused && mediaError != null, '进入需人工恢复的停播状态');
  const seqBeforeClick = neteaseSeq;
  const playToggle = document.querySelector('.nr-dock-island .play-toggle');
  playToggle.click();
  await wait(() => neteaseSeq > seqBeforeClick && !paused, '坏流停播后点播放键恢复');

  // 3. 重连在途切歌，旧恢复不得覆盖新歌
  let releaseStaleResolve;
  holdNeteaseResolve = {
    promise: new Promise(resolveWaiter => {
      releaseStaleResolve = resolveWaiter;
    }),
  };
  mock.timers.tick(timings.minGapMs);
  audio.dispatchEvent(new Event('error'));
  await wait(() => !holdNeteaseResolve, '断流重连请求已在途');
  document.querySelector('.nr-dock-island .transport.is-next').click();
  await wait(() => document.querySelector('.nr-stage-heading h1')?.textContent === '网易乙', '切到网易乙');
  releaseStaleResolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.querySelector('.nr-stage-heading h1')?.textContent, '网易乙', '过期恢复不得覆盖新歌');
  assert.equal(document.querySelectorAll('audio').length, 1);

  // 切歌校验失败不能取消网易乙的退避重连。
  const beforeFailure = neteaseSeq;
  audio.currentTime = 67;
  audio.dispatchEvent(new Event('timeupdate'));
  neteaseOffline = true;
  paused = true;
  audio.dispatchEvent(new Event('error'));
  await wait(() => neteaseSeq === beforeFailure + 1 && paused, '网易乙离线取流失败');
  const { play, workRef, playbackDepsRef } = window.testPlayback;
  const qqWorkspace = workRef.current.qqmusic;
  const deps = playbackDepsRef.current;
  let notice;
  try {
    workRef.current.qqmusic = { ...qqWorkspace, profile: null, identityUnknown: false };
    playbackDepsRef.current = { ...deps, setCustomPlaylistNotice: value => { notice = value; } };
    await play({ provider: 'qqmusic', id: 'QQMID1' }, { type: 'custom' });
    assert.match(notice, /请先登录 QQ 音乐/);
    assert.equal(qqSeq, 0);
  } finally {
    workRef.current.qqmusic = qqWorkspace;
    playbackDepsRef.current = deps;
  }
  neteaseOffline = false;
  window.dispatchEvent(new Event('online'));
  await wait(() => audio.src.endsWith(`/netease-${beforeFailure + 2}.mp3`) && !paused, '校验失败后网易乙重连');
  assert.equal(neteaseSeq, beforeFailure + 2);
  assert.equal(audio.currentTime, 67);
  assert.equal(document.querySelector('.nr-stage-heading h1')?.textContent, '网易乙');

  // 4. QQ 音乐播放中途卡死冻结 -> 看门狗触发自动恢复并从断点续播
  button('返回曲库').click();
  await wait(() => document.querySelector('.app')?.dataset.view === 'library', '返回曲库');
  button('QQ 音乐').click();
  await wait(() => button('QQ测试歌单'), 'QQ测试歌单');
  button('QQ测试歌单').click();
  await wait(() => document.querySelectorAll('.song').length === 1, 'QQ曲目列表');
  activateSong(document.querySelectorAll('.song')[0]);
  await wait(() => qqSeq >= 1 && audio.src.includes('vespermedia.localhost/1111'), 'QQ首次起播');

  audio.currentTime = 65;
  audio.dispatchEvent(new Event('timeupdate'));
  readyState = 1;
  audio.dispatchEvent(new Event('stalled'));
  const freeze = () => mock.timers.tick(timings.stallTimeoutMs + timings.intervalMs);
  freeze();
  await wait(() => qqSeq >= 2 && audio.src.includes('vespermedia.localhost/2222'), 'QQ 卡死看门狗触发自动重载');
  await wait(() => !paused && Math.abs(audio.currentTime - 65) < 0.01, 'QQ 从断点 65 秒继续播放');
  assert.equal(document.querySelectorAll('audio').length, 1);

  // 5. 最后一次 timeupdate 后时钟又走了一段，然后静默冻结，首次解析也断网。
  globalThis.__VESPER_RECOVERY_TIMINGS__.maxAttempts = 3;
  audio.currentTime = 72;
  qqOffline = true;
  mock.timers.tick(timings.intervalMs); // 首次检查记录从 65 到 72 秒的进度
  freeze();
  await wait(() => qqSeq === 3, '无 stalled/error/timeupdate 的静默冻结');
  qqOffline = false;
  mock.timers.tick(timings.minGapMs);
  await wait(() => qqSeq === 4 && !paused, '没有 online 事件也能退避重试');
  assert.equal(audio.currentTime, 72);
  assert(audio.src.includes('vespermedia.localhost/4444'));

  // 6. 预算耗尽后停止，手动恢复重置预算。退避期间暂停必须取消 online 和定时重试。
  audio.dispatchEvent(new Event('error'));
  mock.timers.tick(timings.minGapMs);
  await wait(() => paused, '自动重连达到上限');
  window.dispatchEvent(new Event('online'));
  assert.equal(qqSeq, 4);
  playToggle.click();
  await wait(() => qqSeq === 5 && !paused, '手动恢复');
  globalThis.__VESPER_RECOVERY_TIMINGS__.minGapMs = 150;
  qqOffline = true;
  audio.dispatchEvent(new Event('error'));
  await wait(() => qqSeq === 6 && paused, '等待下一次重连');
  playToggle.click();
  qqOffline = false;
  window.dispatchEvent(new Event('online'));
  mock.timers.tick(200);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(qqSeq, 6);
  assert(paused);

  // 7. 网络恢复事件可以提前唤醒退避，仍须重新获取 URL。
  playToggle.click();
  await wait(() => qqSeq === 7 && !paused, '暂停后手动恢复');
  globalThis.__VESPER_RECOVERY_TIMINGS__.minGapMs = 10000;
  qqOffline = true;
  audio.dispatchEvent(new Event('error'));
  await wait(() => qqSeq === 8 && paused, '网络中断后进入长退避');
  qqOffline = false;
  window.dispatchEvent(new Event('online'));
  await wait(() => qqSeq === 9 && !paused, 'online 提前唤醒');
  assert.equal(audio.currentTime, 72);
  assert(audio.src.includes('vespermedia.localhost/9999'));

  // 8. 换源归零后，元数据到达前暂停，手动播放仍使用原断点。
  timings.minGapMs = 0;
  timings.maxAttempts = 6;
  for (const lateEvent of [null, 'playing', 'seeked']) {
    audio.currentTime = 71.8;
    audio.dispatchEvent(new Event('timeupdate'));
    audio.currentTime = 72;
    const beforeRecovery = qqSeq;
    let resolveStream;
    pendingQqResolve = new Promise(resolve => { resolveStream = resolve; });
    deferMetadata = true;
    audio.dispatchEvent(new Event('error'));
    await wait(() => qqSeq === beforeRecovery + 1, '等待重连取流');
    // 旧音源迟到的非零进度不能清掉断点或断流标记。
    audio.dispatchEvent(new Event('timeupdate'));
    if (lateEvent) {
      assert(!audio.paused && audio.readyState >= 3, lateEvent + ' 前旧音源应可播放');
      audio.dispatchEvent(new Event(lateEvent));
    }
    pendingQqResolve = null;
    resolveStream({ data: [{ code: 200, url: `http://vespermedia.localhost/${'a'.repeat(40)}` }] });
    await wait(() => rejectPendingPlay, '换源后等待元数据');
    assert.equal(audio.currentTime, 0);
    playToggle.click();
    assert(paused);
    deferMetadata = false;
    readyState = 1;
    audio.dispatchEvent(new Event('loadedmetadata'));
    playToggle.click();
    await wait(() => !paused && readyState === 4, '暂停后再次播放');
    assert.equal(qqSeq, beforeRecovery + 2, '媒体错误已清除，断流标记仍应触发重新取流');
    assert.equal(audio.currentTime, 72, '恢复中暂停不能丢失断点');
  }
  timings.maxAttempts = 4;

  // 9. 后台卡住时，已缓冲的部分先原位续播，不能直接丢弃缓存。
  const beforeStall = qqSeq;
  const previousLoads = loadCount;
  const currentTime = Object.getOwnPropertyDescriptor(dom.window.HTMLMediaElement.prototype, 'currentTime');
  const seeks = [];
  Object.defineProperties(audio, {
    buffered: { configurable: true, value: { length: 1, start: () => 55, end: () => 100 } },
    seekable: { configurable: true, value: { length: 1, start: () => 0, end: () => 220 } },
    currentTime: {
      configurable: true,
      get: currentTime.get,
      set(value) {
        seeks.push(value);
        currentTime.set.call(this, value);
      },
    },
  });
  // 模拟后台 timeupdate 延迟，媒体时钟本身仍在正常前进。
  for (const t of [73, 74, 75, 76]) {
    currentTime.set.call(audio, t);
    mock.timers.tick(timings.intervalMs);
  }
  assert.deepEqual(seeks, []);
  mock.timers.tick(2 * timings.intervalMs);
  assert.deepEqual(seeks, [76], '有缓存时先在当前位置重新定位一次');
  audio.dispatchEvent(new Event('seeked'));
  audio.dispatchEvent(new Event('playing'));
  currentTime.set.call(audio, 77);
  audio.dispatchEvent(new Event('timeupdate'));
  mock.timers.tick(2 * timings.intervalMs);
  assert.deepEqual(seeks, [76, 77], '真正前进后才能再次尝试');
  assert.equal(qqSeq, beforeStall);
  assert.equal(loadCount, previousLoads);

  // 10. 设备反复发出 playing 却没有推进时，原有重连期限仍然有效。
  audio.dispatchEvent(new Event('seeked'));
  for (let i = 0; i < 2; i++) {
    audio.dispatchEvent(new Event('waiting'));
    audio.dispatchEvent(new Event('playing'));
    mock.timers.tick(timings.intervalMs);
  }
  await wait(() => qqSeq === beforeStall + 1 && loadCount > previousLoads, '原位续播无效后按原期限重连');
  assert.equal(audio.currentTime, 77);
  assert.equal(loadCount, previousLoads + 1);
  assert(!paused);

  // 11. 第四次取流跨过窗口边界，首次记录过期后仍可重试。
  const realNow = Date.now;
  const base = realNow() + timings.windowMs;
  let seconds = 0;
  Date.now = () => base + seconds * 1000;
  try {
    const before = qqSeq;
    for (const [index, at] of [0, 10, 20].entries()) {
      seconds = at;
      audio.dispatchEvent(new Event('error'));
      await wait(() => qqSeq === before + index + 1 && !paused, '窗口内成功恢复');
    }
    seconds = 58;
    let failResolve;
    pendingQqResolve = new Promise((_, reject) => { failResolve = reject; });
    audio.dispatchEvent(new Event('error'));
    await wait(() => qqSeq === before + 4, '第 58 秒发起第四次取流');
    seconds = 63;
    pendingQqResolve = null;
    failResolve(Error('network unavailable'));
    await wait(() => qqSeq === before + 5 && !paused, '第 63 秒仍有额度重试');
    assert.equal(audio.currentTime, 77);
  } finally {
    Date.now = realNow;
  }

  // 12. 后台定时器完全不运行，只让宿主计时返回，仍能检测卡死。
  const beforeTick = qqSeq;
  assert.equal(hostTick, undefined, '前台不应启动宿主计时');
  hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  const tick = hostTick;
  assert.equal(typeof tick, 'function');
  Date.now = () => base + 130000;
  try {
    tick();
    await wait(() => qqSeq === beforeTick + 1 && !paused, '后台仅凭宿主时钟自动恢复');
    assert.equal(audio.currentTime, 77);
    const lateTick = hostTick;
    assert.notEqual(lateTick, tick);
    playToggle.click();
    assert(paused);
    Date.now = () => base + 150000;
    await sleep(20);
    audio.dispatchEvent(new Event('waiting'));
    await sleep(20);
    lateTick();
    window.dispatchEvent(new Event('focus'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(qqSeq, beforeTick + 1, '迟到的宿主时钟和窗口聚焦不应打断手动暂停');
    assert.equal(hostTick, lateTick, '暂停后不再请求宿主计时');
    assert(paused);
  } finally {
    Date.now = realNow;
  }

  console.log('通过：静默冻结、取流失败退避、暂停取消、online 唤醒、网易云/QQ 断流与卡死自愈、坏流拖动进度条与点播放恢复、在途切歌隔离与单 audio 约束');
} finally {
  mock.timers.reset();
  delete globalThis.__VESPER_RECOVERY_TIMINGS__;
  delete globalThis.isTauri;
  dom.window.close();
  if (resolve(temp).startsWith(resolve(tmpdir(), 'prism-recovery-'))) {
    await rm(temp, { recursive: true, force: true });
  }
}
