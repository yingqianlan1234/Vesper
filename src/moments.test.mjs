// Drive the shipping entry with synthetic tracks, one audio element and no network.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { momentFor, momentTarget, readMoments, writeMoments } from './moments.js';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = window.document;
globalThis.isTauri = true;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const key of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[key] = window[key];
const media = window.HTMLMediaElement.prototype;
let paused = true;
Object.defineProperties(media, {
  duration: { get: () => 180 }, paused: { get: () => paused }, readyState: { get: () => 4 },
});
media.pause = () => { paused = true; };
media.load = () => {};
media.play = async function () {
  paused = false;
  for (const name of ['loadedmetadata', 'play', 'playing']) this.dispatchEvent(new Event(name));
};
const $ = selector => document.querySelector(selector);
const contextMenuAllowed = target =>
  target.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

const wait = async fn => {
  for (let i = 0; i < 250; i++) {
    if (fn()) return;
    await new Promise(done => setTimeout(done, 10));
  }
  assert.fail(String(fn) + ' / ' + document.body.textContent.slice(-480));
};
const button = name => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === name);
const open = async () => {
  const stage = $('.app').dataset.view === 'stage';
  $(stage ? '.nr-stage-actions [aria-label="记片刻"]' : '.nr-personal .nr-moments-trigger').click();
  await wait(() => $('.nr-moments'));
  assert.ok(!button('复制歌词'), 'the global moments view has no lyric action');
};
const close = async () => {
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  await wait(() => !$('.nr-moments'));
};
const resolves = [];
let deny = false;
let userId = '100';
window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
  switch (cmd) {
    case 'host_capabilities': return { qqMusic: true };
    case 'playback_state_load': return args?.provider === 'last'
      ? { status: 'ok', provider: 'qqmusic' } : { status: 'empty' };
    case 'netease_account': return { profile: null };
    case 'qq_web_account': return { profile: { userId, nickname: '合成' + userId } };
    case 'qq_web_playlists': return { playlist: [{ id: '1', name: '合成歌单' }] };
    case 'qq_web_playlist_tracks': return { hasMore: false, songs: ['A', 'B'].map(id => ({
      id, name: '同名曲', artists: [{ name: '同一歌手' }], mediaMid: 'MID' + id, duration: 180000,
      album: { picUrl: 'https://example.invalid/cover' }, token: 'not-for-storage',
    })) };
    case 'qq_web_lyric': return { lrc: { lyric: '[00:01.00]首句\n[00:21.25]歌词不得保存\n[03:01.00]超时尾句' } };
    case 'qq_web_resolve':
      resolves.push([args.mid, args.mediaMid]);
      if (deny === true) throw Error('歌曲已下架');
      return { data: [{ code: 200, url: 'vespermedia://localhost/' + args.mid,
        freeTrialInfo: deny === 'trial' ? { start: 0, end: 30 } : null }] };
    case 'playback_state_save': return { saved: true };
    default: throw Error('unexpected IPC ' + cmd);
  }
} };

try {
  const dir = join(process.cwd(), 'dist/assets');
  const entry = (await readdir(dir)).find(file => /^index-.*\.js$/.test(file));
  await import(pathToFileURL(join(dir, entry)).href);
  await wait(() => button('QQ 音乐'));
  button('QQ 音乐').click();
  await wait(() => button('合成歌单'));
  button('合成歌单').click();
  await wait(() => $('.song'));
  assert.equal(contextMenuAllowed($('.song')), false, 'library rows suppress the WebView menu');
  assert.equal(contextMenuAllowed($('.nr-ambient-layer')), false, 'plain surfaces suppress the WebView menu');
  assert.equal(contextMenuAllowed($('input[type="range"]')), false, 'sliders suppress the WebView menu');
  assert.equal(contextMenuAllowed($('.nr-search-host input')), true, 'search keeps text editing actions');
  assert.ok(!$('.nr-moments'), 'right-click outside lyrics should not open Moments');
  $('.song').click();
  const audio = $('audio');
  await wait(() => !paused && audio.src.endsWith('/A'));
  await wait(() => $('.lyric-line') || $('.nr-current-trigger'));
  if (!$('.lyric-line')) $('.nr-current-trigger').click();
  await wait(() => document.querySelectorAll('.lyric-line').length >= 2);
  audio.currentTime = 36;
  assert.equal(contextMenuAllowed(document.querySelectorAll('.lyric-line')[1]), false, 'lyric marks replace the native menu');
  await wait(() => $('.nr-moments input'));
  assert.equal(contextMenuAllowed($('.nr-moments input')), true, 'note inputs keep text editing actions');
  assert.equal(audio.currentTime, 36);
  $('.nr-moments input').value = '桥段';
  button('保存片刻').click();
  await wait(() => $('.nr-moment-play'));
  assert.equal(readMoments()[0].atMs, 21250);
  assert.equal(readMoments()[0].note, '桥段');
  $('.nr-moments input').value = '桥段二';
  button('更新备注').click();
  await wait(() => readMoments()[0].note === '桥段二');
  $('.nr-moments input').value = '未提交的修改';
  button('复制歌词').click();
  await wait(() => $('.nr-moments textarea'));
  assert.equal(document.querySelectorAll('[role="dialog"][aria-modal="true"]').length, 1);
  assert.equal($('.nr-moments textarea').value, '首句\n歌词不得保存\n超时尾句');
  assert.ok($('.nr-moments textarea').readOnly);
  button('记下片刻').click();
  await wait(() => !$('.nr-moments textarea'));
  assert.equal($('.nr-moments input').value, '未提交的修改');
  assert.equal(audio.currentTime, 36);
  assert.equal(readMoments().length, 1);
  assert.doesNotMatch(window.localStorage.getItem('vesper.moments.v1'), /歌词|not-for-storage|:\/\/|token|picUrl/);
  await close();
  assert.ok(!button('复制歌词'), 'no standalone copy action on stage');
  const tail = document.querySelectorAll('.lyric-line')[2];
  tail.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await wait(() => $('.nr-moments textarea'));
  assert.ok(!$('.nr-moments input'), 'a cue outside track duration is copyable but not pinnable');
  assert.equal($('.nr-moments textarea').value, '首句\n歌词不得保存\n超时尾句');
  await close();
  assert.equal(document.activeElement, tail);
  audio.currentTime = 1.25;
  await open();
  audio.currentTime = 9;
  button('保存片刻').click();
  await wait(() => readMoments().length === 2);
  assert.equal(readMoments()[0].atMs, 1250);
  await close();
  await open();
  $('.nr-moment-play').click();
  await wait(() => !$('.nr-moments'));
  assert.equal(audio.currentTime, 0);
  assert.equal(resolves.length, 1);
  $('[aria-label="下一首"]').click();
  await wait(() => !paused && audio.src.endsWith('/B'));
  audio.currentTime = 51;
  await open();
  const replay = () => document.querySelectorAll('.nr-moment-play')[1].click();
  for (deny of [true, 'trial']) {
    const count = resolves.length;
    replay();
    await wait(() => resolves.length > count && $('.nr-moments')?.textContent.includes('无法回听'));
    assert.deepEqual(resolves.at(-1), ['A', 'MIDA']);
    assert.ok(!paused && audio.src.endsWith('/B') && audio.currentTime === 51);
  }
  deny = false;
  replay();
  await wait(() => !$('.nr-moments') && audio.src.endsWith('/A'));
  assert.equal(audio.currentTime, 19.25);
  assert.equal(document.querySelectorAll('audio').length, 1);
  $('[aria-label="下一首"]').click();
  await wait(() => audio.src.endsWith('/B'));
  await open();
  $('[aria-label^="删除片刻"]').click();
  await wait(() => $('[aria-label^="确认删除 "]'));
  $('[aria-label^="确认删除 "]').click();
  await wait(() => readMoments().length === 1);
  await close();
  button('返回曲库').click();
  await wait(() => $('.app').dataset.view === 'library');
  userId = '200';
  $('.account-name').click();
  await wait(() => $('.nr-action-menu:not([hidden]) .account-refresh'));
  $('.account-refresh').click();
  await wait(() => button('合成200 · 刷新'));
  await open();
  assert.ok(!$('.nr-moment-play') && !$('.nr-moments').textContent.includes('桥段'));
  assert.equal(readMoments().length, 1);
  const pin = momentFor({ provider: 'local', id: 'abc', name: '本地', path: '/file.mp3' }, 3);
  writeMoments(pin);
  await close();
  await open();
  assert.equal(document.querySelectorAll('.nr-moment-play').length, 1);
  assert.ok($('.nr-moment-play').textContent.includes('本地'));
  assert.equal(momentTarget(pin, { local: {} }).startAt, 1);
  assert.doesNotMatch(JSON.stringify(pin), /file.mp3/);
  assert.equal(momentFor({ ...pin.track, id: '/file.mp3' }, 3), null);
  const cloud = momentFor({ provider: 'netease', accountId: 7, id: 1, name: '云盘', t: 1 }, 10);
  assert.equal(momentTarget(cloud, { netease: { profile: { userId: 7 } } }).song.isCloud, true);
  assert.equal(momentTarget(cloud, { netease: { profile: { userId: 8 } } }), null);
  window.localStorage.setItem('vesper.moments.v1', 'bad');
  assert.throws(() => writeMoments(pin), /未覆盖/);
  assert.equal(window.localStorage.getItem('vesper.moments.v1'), 'bad');
  console.log('Moments: exact lyric / position, local isolation, unavailable rollback and replay OK');
} finally {
  dom.window.close();
}
