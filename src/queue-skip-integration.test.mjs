import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const temp = await mkdtemp(join(tmpdir(), 'prism-queue-skip-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = window.document;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const name of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[name] = window[name];

const tracks = ['A', 'B', 'C', 'D'].map((name, index) => ({ id: index + 1, name }));
const attempts = [];
const outcomes = new Map();
const missing = { data: [{ code: 200, url: null }] };
const denied = { data: [{ code: 403, url: 'https://example.invalid/denied' }] };
const source = id => 'https://example.invalid/song/' + id;
let paused = true;
window.__TAURI_INTERNALS__ = {
  async invoke(command, args) {
    switch (command) {
      case 'netease_account': return { profile: { userId: 456, nickname: '合成网易账号' } };
      case 'qq_web_account': return { profile: null };
      case 'netease_playlists': return { playlist: [{ id: 1, name: '跳过测试队列' }], more: false };
      case 'netease_playlist': return { songs: tracks, hasMore: false };
      case 'netease_likelist': return { code: 200, ids: [] };
      case 'netease_lyric': return { lrc: { lyric: '' } };
      case 'playback_state_load': return { status: 'empty' };
      case 'playback_state_save':
      case 'netease_recent_add': return { saved: true };
      case 'netease_url':
        attempts.push(args.id);
        // 模拟每次重新检查可播性，避免缓存遮蔽后续失败。
        return outcomes.get(args.id)?.() ?? { data: [{ code: 200, expi: 0, url: source(args.id) }] };
      default: throw Error('unexpected IPC ' + command);
    }
  },
};

Object.defineProperty(window.HTMLMediaElement.prototype, 'paused', { get: () => paused });
window.HTMLMediaElement.prototype.load = function () {};
window.HTMLMediaElement.prototype.pause = function () {
  paused = true;
  this.dispatchEvent(new Event('pause'));
};
window.HTMLMediaElement.prototype.play = function () {
  paused = false;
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
const notice = () => document.querySelector('.nr-playback-status')?.textContent;
const skippedTwo = '已跳过 2 首无法播放的歌曲';
const select = id => document.querySelectorAll('.song')[id - 1]
  .dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
const toggle = name => document.querySelector(`button[aria-label="${name}"]`).click();
const playing = id => audio().src === source(id) && !paused;
const resetTo = async id => {
  select(id);
  await wait(() => playing(id) && !notice(), '恢复测试起点');
  attempts.length = 0;
};
const end = () => {
  paused = true;
  audio().dispatchEvent(new Event('ended'));
};

try {
  const built = await build({
    configFile: false, logLevel: 'error', plugins: [react()],
    build: { outDir: temp, emptyOutDir: false, rollupOptions: { input: resolve('src/main.jsx') } },
  });
  await import(pathToFileURL(join(temp, built.output.find(item => item.type === 'chunk' && item.isEntry).fileName)));
  const playlist = () => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '跳过测试队列');
  await wait(playlist, '歌单入口');
  playlist().click();
  await wait(() => document.querySelectorAll('.song').length === 4, '加载 A/B/C/D');
  outcomes.set(2, () => missing);
  outcomes.set(3, () => denied);

  await resetTo(1);
  toggle('下一首');
  await wait(() => playing(4) && notice() === skippedTwo, '下一首跳过 B/C 到 D');
  assert.deepEqual(attempts, [2, 3, 4]);
  attempts.length = 0;
  toggle('上一首');
  await wait(() => playing(1) && notice() === skippedTwo, '上一首跳过 C/B 到 A');
  assert.deepEqual(attempts, [3, 2, 1]);

  await resetTo(1);
  end();
  await wait(() => playing(4) && notice() === skippedTwo, 'ended 跳过 B/C 到 D');
  assert.deepEqual(attempts, [2, 3, 4]);

  await resetTo(1);
  select(2);
  await wait(() => document.body.textContent.includes('未获取到播放资源'), '直接点播保留失败提示');
  assert(playing(1));
  assert.deepEqual(attempts, [2]);
  assert.equal(notice(), '');

  attempts.length = 0;
  outcomes.set(2, () => { throw { code: 'network', message: '模拟网络中断' }; });
  toggle('下一首');
  await wait(() => document.body.textContent.includes('模拟网络中断'), '网络错误保留失败提示');
  assert(playing(1));
  assert.deepEqual(attempts, [2]);
  assert.equal(notice(), '');

  outcomes.set(2, () => missing);
  outcomes.set(4, () => { throw { code: 'permission', message: '模拟无权益' }; });
  outcomes.set(1, () => missing);
  toggle('播放模式：顺序播放');
  await wait(() => document.querySelector('[aria-label="播放模式：列表循环"]'), '列表循环');
  attempts.length = 0;
  end();
  await wait(() => paused && notice() === '队列中暂无可播放的歌曲', '整队不可播');
  assert.deepEqual(attempts, [2, 3, 4, 1]);

  outcomes.delete(1);
  outcomes.delete(4);
  toggle('播放模式：列表循环');
  await wait(() => document.querySelector('[aria-label="播放模式：单曲循环"]'), '单曲循环');
  toggle('播放模式：单曲循环');
  await wait(() => document.querySelector('[aria-label="播放模式：随机播放"]'), '随机播放');
  await resetTo(1);
  const random = Math.random;
  Math.random = () => 0;
  try {
    toggle('下一首');
    await wait(() => playing(4) && notice() === skippedTwo, '随机模式跳过 B/C 且不重复抽取');
    assert.deepEqual(attempts, [2, 3, 4]);
  } finally {
    Math.random = random;
  }

  toggle('播放模式：随机播放');
  await wait(() => document.querySelector('[aria-label="播放模式：顺序播放"]'), '回到顺序播放');
  await resetTo(1);
  let rejectLate;
  outcomes.set(2, () => new Promise((_, reject) => { rejectLate = reject; }));
  toggle('下一首');
  await wait(() => rejectLate, '等待 B 的解析');
  select(4);
  await wait(() => playing(4), '主动切到 D');
  rejectLate({ code: 'upstream', message: 'B 迟到的无版权错误' });
  await new Promise(done => setTimeout(done, 30));
  assert(playing(4));
  assert.deepEqual(attempts, [2, 4]);
  assert.equal(notice(), '');
  assert.equal(document.querySelectorAll('audio').length, 1);

  console.log('通过：手动前后切歌、自动续播、直接点播、网络错误、整队不可播、随机去重和过期跳过隔离');
} finally {
  dom.window.close();
  await rm(temp, { recursive: true, force: true });
}
