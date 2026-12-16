const activateSong = el => {
  const active = document.querySelector('.provider-switch button[aria-pressed="true"]');
  if (active?.textContent.trim() === '网易云') {
    el.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  } else {
    el.click();
  }
};

import { JSDOM } from 'jsdom';
import { build } from 'vite';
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
  mediaError = null;
  networkState = 1;
};

dom.window.HTMLMediaElement.prototype.play = function () {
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
  this.dispatchEvent(new Event('pause'));
};

let neteaseSeq = 0;
let qqSeq = 0;
let holdNeteaseResolve = null;

window.__TAURI_INTERNALS__ = {
  invoke: async cmd => {
    switch (cmd) {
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
    await new Promise(r => setTimeout(r, 10));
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
    plugins: [react()],
    build: { outDir: temp, emptyOutDir: false, rollupOptions: { input: resolve('src/main.jsx') } },
  });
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
  await new Promise(r => setTimeout(r, 45));
  failNextPlay = true;
  audio.dispatchEvent(new Event('error'));
  await wait(() => neteaseSeq >= 3, '第2次自动恢复尝试');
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
  await wait(() => neteaseSeq >= 5, '误差后再自动恢复一次前等待窗口');
  // 若自动恢复已触发并成功，这里显式模拟死流停播态后再测试点播放恢复
  failNextPlay = true;
  await new Promise(r => setTimeout(r, 45));
  audio.dispatchEvent(new Event('error'));
  await wait(() => paused && mediaError != null, '进入需人工恢复的停播状态');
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
  await new Promise(r => setTimeout(r, 45));
  audio.dispatchEvent(new Event('error'));
  await wait(() => !holdNeteaseResolve, '断流重连请求已在途');
  document.querySelector('.nr-dock-island .transport.is-next').click();
  await wait(() => document.querySelector('.nr-stage-heading h1')?.textContent === '网易乙', '切到网易乙');
  releaseStaleResolve();
  await new Promise(r => setTimeout(r, 40));
  assert.equal(document.querySelector('.nr-stage-heading h1')?.textContent, '网易乙', '过期恢复不得覆盖新歌');
  assert.equal(document.querySelectorAll('audio').length, 1);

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
  await wait(() => qqSeq >= 2 && audio.src.includes('vespermedia.localhost/2222'), 'QQ 卡死看门狗触发自动重载');
  await wait(() => !paused && Math.abs(audio.currentTime - 65) < 0.01, 'QQ 从断点 65 秒继续播放');
  assert.equal(document.querySelectorAll('audio').length, 1);

  console.log('通过：网易云/QQ 断流与卡死自愈、坏流拖动进度条与点播放恢复、在途切歌隔离与单 audio 约束');
} finally {
  delete globalThis.__VESPER_RECOVERY_TIMINGS__;
  dom.window.close();
  if (resolve(temp).startsWith(resolve(tmpdir(), 'prism-recovery-'))) {
    await rm(temp, { recursive: true, force: true });
  }
}
