import { extractStagePalette, stageHues } from './accent.js';
import { loadAudioPrefs } from './audio-prefs.js';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const temp = await mkdtemp(join(tmpdir(), 'vesper-stage-preview-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
globalThis.window = dom.window;
Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const name of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[name] = window[name];

assert.deepEqual(await extractStagePalette(null), [266, 72]);
assert.deepEqual(stageHues([0,0,0,255,255,255,255,255]), [266, 72]);
const red = stageHues([255,0,0,255]);
assert.equal(red[1] - red[0], 86);
assert.equal(loadAudioPrefs({ getItem: () => '{"stageStyle":"unknown"}' }).stageStyle, 'classic');
let calls = [];
let observers = 0;
globalThis.ResizeObserver = class {
  observe(node) { if (node.tagName === 'CANVAS') { observers++; this.canvas = node; } }
  disconnect() { if (this.canvas) observers--; }
  unobserve() {}
};
Object.defineProperties(window.HTMLCanvasElement.prototype, {
  clientWidth: { value: 1440 }, clientHeight: { value: 732 },
});
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
  get: (_, method) => (...args) => {
    calls.push([method, ...args]);
    if (method === 'createRadialGradient') return { addColorStop() {} };
  },
});

const tracks = ['A', 'B', 'C', 'D'].map((name, index) => ({ id: index + 1, name, ar: [{ name: '歌手' }], al: { name: '专辑' }, picUrl: `https://example.invalid/${name}.jpg` }));
const attempts = [];
const source = id => 'https://example.invalid/song/' + id;
let paused = true;
const random = Math.random;
window.__TAURI_INTERNALS__ = {
  async invoke(command, args) {
    switch (command) {
      case 'netease_account': return { profile: { userId: 456, nickname: '合成网易账号' } };
      case 'qq_web_account': return { profile: null };
      case 'netease_playlists': return { playlist: [{ id: 1, name: '舞台歌单' }], more: false };
      case 'netease_playlist': return { songs: tracks, hasMore: false };
      case 'netease_likelist': return { code: 200, ids: [] };
      case 'netease_lyric': return { lrc: {
        lyric: args.id === 4 ? '[00:01.00]短句\n[00:03.00]' + '山河'.repeat(60) + '\n[00:07.00]尾句\n[00:09.00]A very long sentence in English\n[00:13.00]山河\n[00:15.00]风吹过 a very long way home' : args.id === 3 ? '' : '[00:08.00]第一句\n[00:31.00]副歌 <b>纯文本</b>\n[01:20.50]尾声',
      } };
      case 'playback_state_load': return { status: 'empty' };
      case 'playback_state_save':
      case 'netease_recent_add': return { saved: true };
      case 'netease_url':
        attempts.push(args.id);
        return { data: [{ code: 200, url: source(args.id) }] };
      default: throw Error('unexpected IPC ' + command);
    }
  },
};

Object.defineProperty(window.HTMLMediaElement.prototype, 'paused', { get: () => paused });
Object.defineProperty(window.HTMLMediaElement.prototype, 'duration', { get: () => 120 });
Object.defineProperty(window.HTMLMediaElement.prototype, 'readyState', { get: () => 4 });
window.HTMLMediaElement.prototype.load = function () {};
window.HTMLMediaElement.prototype.pause = function () {
  paused = true;
  this.dispatchEvent(new Event('pause'));
};
window.HTMLMediaElement.prototype.play = function () {
  paused = false;
  this.dispatchEvent(new Event('loadedmetadata'));
  this.dispatchEvent(new Event('play'));
  this.dispatchEvent(new Event('playing'));
  return Promise.resolve();
};

const wait = async (predicate, description) => {
  for (let i = 0; i < 300; i++) {
    if (predicate()) return;
    await new Promise(done => setTimeout(done, 10));
  }
  assert.fail('等待超时 ' + description + '，播放请求 ' + attempts.join(','));
};
const audio = () => document.querySelector('audio');
const find = selector => document.querySelector(selector);
const slider = () => find('[aria-label="播放进度"]');
const tip = () => find('.nr-seek-tip');
const cue = () => find('.nr-seek-lyric')?.textContent;
const pointer = (type, seconds, pointerType = 'mouse') => {
  const event = new window.MouseEvent(type, { bubbles: true, clientX: seconds + 7 });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  slider().dispatchEvent(event);
};
const playing = id => audio().src === source(id) && !paused;

try {
  const built = await build({
    configFile: false, logLevel: 'error',
    plugins: [react(), {
      name: 'count-app-renders',
      enforce: 'pre',
      transform(code, id) {
        if (id.replaceAll('\\', '/').endsWith('/src/App.jsx')) {
          return code.replace(/export function App\([\s\S]*?\) \{/,
            '$&\nglobalThis.__stageRenders = (globalThis.__stageRenders || 0) + 1;');
        }
      },
    }],
    build: { outDir: temp, emptyOutDir: false, rollupOptions: { input: resolve('src/main.jsx') } },
  });
  await import(pathToFileURL(join(temp, built.output.find(x => x.type === 'chunk' && x.isEntry).fileName)));
  const playlist = () => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '舞台歌单');
  await wait(playlist, '歌单');
  playlist().click();
  await wait(() => document.querySelectorAll('.song').length === 4, '四首歌曲');
  document.querySelectorAll('.song')[1].dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  await wait(() => playing(2) && find('.lyric-panel')?.textContent.includes('第一句'), '舞台歌词');
  await wait(() => !find('.nr-radio-stage').hasAttribute('inert'), '入场结束');
  const shared = audio();
  shared.currentTime = 17;
  shared.dispatchEvent(new Event('timeupdate'));
  await wait(() => find('.current-line')?.textContent === '第一句', '当前歌词');
  const before = globalThis.__stageRenders;
  assert.ok(before > 0);
  slider().getBoundingClientRect = () => ({ left: 0, width: 134 });
  pointer('pointermove', 3);
  await new Promise(done => setTimeout(done, 30));
  assert.equal(tip(), null, '掠过进度条不闪歌词浮层');
  await wait(() => tip()?.textContent === '0:03', '前奏只显示时间');
  pointer('pointermove', 31);
  await wait(() => cue() === '副歌 <b>纯文本</b>', '精确命中歌词边界');
  assert.equal(tip().querySelector('b'), null);
  pointer('pointermove', 81);
  await wait(() => cue() === '尾声', '向后跳');
  pointer('pointermove', 30);
  await wait(() => cue() === '第一句', '向前回拖');
  assert.equal(shared.currentTime, 17);
  assert.equal(globalThis.__stageRenders, before, '预览不重绘 App');
  assert.deepEqual(attempts, [2]);
  // Give JSDOM a scrollable verse and freeze every animation 27px before
  // its destination, so manual takeover can be checked without wall time.
  const panel = find('.lyric-lines');
  Object.defineProperties(panel, { clientHeight: { value: 260 }, scrollHeight: { value: 680 } });
  const moving = new Set();
  for (const [index, row] of [...panel.children].entries()) {
    Object.defineProperties(row, { offsetTop: { value: 110 + 80 * index }, offsetHeight: { value: 40 } });
    row.animate = () => {
      moving.add(row);
      row.style.translate = '0px 27px';
      return { cancel() { moving.delete(row); row.style.translate = ''; } };
    };
  }
  pointer('pointerdown', 31, 'touch');
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(slider(), '32');
  slider().dispatchEvent(new Event('input', { bubbles: true }));
  await wait(() => shared.currentTime === 32 && tip()?.textContent.startsWith('0:32'), '拖动时显示实际目标');
  pointer('pointerup', 32, 'touch');
  await wait(() => !tip(), '松手关闭');

  await wait(() => moving.size && panel.scrollTop === 80, '切行时开始跟随');
  panel.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true }));
  await wait(() => find('.lw-lyric-follow'), '手动滚动接管');
  assert.equal(panel.scrollTop, 80 - 27, '中途接管应保留屏幕上的位置，不跳到动画终点');
  assert.equal(moving.size, 0);
  find('.lw-lyric-follow').click();
  await wait(() => moving.size && panel.scrollTop === 80, '返回当前行');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  await wait(() => moving.size === 0, '进入后台立即取消未完成的跟随动画');
  delete document.visibilityState;
  document.dispatchEvent(new Event('visibilitychange'));

  // Deliberately choose a different random target from the visible sleeve.
  for (const mode of ['列表循环', '单曲循环', '随机播放']) {
    find('.nr-mode-btn').click();
    await wait(() => find('.nr-mode-btn').title.endsWith(mode), mode);
  }
  Math.random = () => .99;
  const right = find('.nr-wave-card.is-next-1');
  assert.equal(right.nextElementSibling.textContent, 'C');
  right.click();
  await wait(() => playing(3) && find('.nr-wave-card.is-prev-1')?.getAttribute('aria-label') === '播放 B',
    '随机模式下点右边封面准确播放 C');
  pointer('pointermove', 35);
  await wait(() => tip()?.textContent === '0:35', '无歌词只显示时间');
  find('.nr-wave-card.is-prev-1').click();
  await wait(() => playing(2), '点左边封面播放 B');
  find('.transport.is-next').click();
  await wait(() => playing(4), '底栏下一首仍遵循随机规则');
  assert.deepEqual(attempts, [2, 3, 2, 4]);
  assert.equal(audio(), shared);
  assert.equal(document.querySelectorAll('audio').length, 1);
  const button = label => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label);
  const select = async (label, mode) => {
    find('.nr-top-settings-btn').click();
    await wait(() => button('外观与主题'), '打开设置');
    button('外观与主题').click();
    await wait(() => find('[aria-label="舞台样式"]'), '样式选择');
    assert.equal(document.querySelectorAll('[aria-label="舞台样式"] button').length, 7);
    button(label).click();
    await wait(() => loadAudioPrefs(window.localStorage).stageStyle === mode, '持久化 ' + label);
    find('[title="点击展开正在播放与歌词"]').click();
    await wait(() => find(mode === 'classic' ? '.nr-cover-wave' : '.cs-' + mode), label);
  };
  const seek = seconds => {
    shared.currentTime = seconds;
    shared.dispatchEvent(new Event('timeupdate'));
  };
  await select('潮幕', 'curtain');
  seek(2);
  await wait(() => find('.cs-lines h1')?.textContent === '短句', '潮幕当前句');
  await select('潮声谱', 'score');
  assert.equal(document.querySelectorAll('.cs-art i').length, 61);
  seek(4);
  await wait(() => find('.cs-lines p')?.textContent === '尾句', '潮声谱下一句');
  await select('风折页', 'folds');
  const long = find('.cs-lines h1');
  assert.equal(long.textContent.length, 120);
  assert.equal(long.style.getPropertyValue('--chars'), '120');
  const style = document.createElement('style');
  style.textContent = built.output.find(x => x.fileName.endsWith('.css') && x.source.includes('.cs-folds')).source;
  document.head.append(style);
  const css = window.getComputedStyle(long);
  assert.equal(css.overflow, 'hidden');
  assert.equal(css.textOverflow, 'ellipsis');
  assert.equal(css.maxInlineSize, '100%');
  assert.equal(window.getComputedStyle(long.parentElement).writingMode, 'vertical-rl');
  seek(10);
  await wait(() => find('.cs-lines.is-horizontal h1')?.textContent.startsWith('A very'), '外文横排');
  seek(16);
  await wait(() => find('.cs-lines.is-horizontal h1')?.textContent.startsWith('风吹过'), '中外文混排');
  const cover = () => find('.cs-art').style.getPropertyValue('--cover');
  assert.match(cover(), /D\.jpg/);
  find('.transport.is-next').click();
  await wait(() => attempts.length > 4 && playing(attempts.at(-1)) && find('.cs-song strong')?.textContent !== 'D', '风折页切歌');
  const track = tracks[attempts.at(-1) - 1];
  assert.equal(find('.cs-song strong').textContent, track.name);
  assert.ok(cover().includes(track.picUrl));
  await select('取色光场', 'glow');
  const thumbnail = find('.cs-glow img');
  thumbnail.dispatchEvent(new Event('error'));
  assert.equal(thumbnail.hidden, true);
  assert.equal(find('.cs-signature strong').textContent, track.name);
  await select('星轨', 'orbit');
  assert.equal(find('.cs-orbit img'), null);
  assert.equal(calls.filter(([method]) => method === 'ellipse').length, 6);
  const firstSky = calls;
  calls = [];
  await select('诗笺', 'poem');
  assert.equal(observers, 0);
  await select('星轨', 'orbit');
  assert.deepEqual(calls, firstSky);
  calls = [];
  find('.transport.is-next').click();
  await wait(() => calls.length && playing(attempts.at(-1)), '星轨换歌');
  assert.notDeepEqual(calls, firstSky);
  await select('经典', 'classic');
  const choose = async id => {
    const tile = () => find('.nr-wave-card[aria-label="播放 ' + tracks[id - 1].name + '"]');
    if (!playing(id)) {
      await wait(tile, '选择歌曲 ' + id);
      tile().click();
      await wait(() => playing(id), '播放歌曲 ' + id);
    }
    await select('诗笺', 'poem');
  };
  await choose(3);
  await wait(() => find('.cs-window')?.textContent === 'C', '纯音乐仅曲名');
  assert.equal(find('.cs-signature').textContent, '歌手 · 专辑');
  await select('经典', 'classic');
  await choose(4);
  seek(8);
  await wait(() => find('.cs-window [aria-current=true]')?.textContent === '尾句', '诗笺换句');
  assert.equal(document.querySelectorAll('.cs-window p').length, 5);
  const transition = () => window.getComputedStyle(find('.cs-window [aria-current=true]')).transition;
  assert.match(transition(), /transform/);
  shared.pause();
  await wait(() => transition() === 'none', '诗笺暂停取消过渡');
  seek(2);
  await wait(() => find('.cs-window [aria-current=true]')?.textContent === '短句', '诗笺暂停切句');
  assert.equal(transition(), 'none');
  await shared.play();
  await wait(() => transition().includes('transform'), '诗笺恢复过渡');
  await select('经典', 'classic');
  assert.equal(find('.cover-stage'), null);
  assert.equal(audio(), shared);
  console.log('通过：七套舞台切换、双色回退、星轨复现、诗笺纯音乐、偏好回读、同步歌词、竖排长句裁切规则及外文横排');
  console.log('通过：歌词悬停、回拖、触摸、无歌词、随机点封面及底栏切歌，单一音频');
} finally {
  Math.random = random;
  delete globalThis.__stageRenders;
  dom.window.close();
  await rm(temp, { recursive: true, force: true });
}
