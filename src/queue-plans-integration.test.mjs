// Run after npm run build. Real React entry, fake audio clock and IPC only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { isStop, markStop, retainStop } from './queue-plans.js';

const duplicate = { id: 1, name: '同一首', provider: 'netease' };
const original = { tracks: [duplicate, duplicate] };
const marker = markStop(original, 1);
assert(!isStop(marker.plan, marker.queue.tracks[0]));
assert(isStop(marker.plan, retainStop(marker.queue.tracks[1], { ...duplicate })));
assert.equal(JSON.stringify(marker.queue), JSON.stringify(original));

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = window.document;
globalThis.isTauri = true;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const name of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[name] = window[name];

const waitMs = ms => new Promise(done => setTimeout(done, ms));
const wait = async (fn, label) => {
  for (let i = 0; i < 300; ++i) {
    if (fn()) return;
    await waitMs(10);
  }
  assert.fail(label + ': ' + document.body.textContent.slice(-450));
};
const find = selector => document.querySelector(selector);
const textButton = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
const label = name => find(`button[aria-label="${name}"]`);
const dbl = index => document.querySelectorAll('.song')[index]
  .dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
const marks = () => [...document.querySelectorAll('.nr-stop-btn')];
const marked = () => marks().findIndex(b => b.getAttribute('aria-pressed') === 'true');
const notice = () => find('.nr-playback-status').textContent;
const media = window.HTMLMediaElement.prototype;
let paused = true;
let rejectPlay = false;
Object.defineProperties(media, {
  paused: { get: () => paused },
  duration: { get: () => 240 },
  src: {
    get() { return this.getAttribute('src') || ''; },
    set(url) {
      this.setAttribute('src', url);
      this.currentTime = 0;
      paused = true;
      this.dispatchEvent(new Event('loadedmetadata'));
    },
  },
});
media.pause = function () { paused = true; this.dispatchEvent(new Event('pause')); };
media.load = () => {};
media.play = async function () {
  if (rejectPlay) { rejectPlay = false; throw Error('模拟音频启动失败'); }
  paused = false;
  this.dispatchEvent(new Event('playing'));
};
const audio = () => find('audio');
const end = () => { paused = true; audio().dispatchEvent(new Event('ended')); };
const current = id => audio().src.endsWith('/' + id);
const playing = id => current(id) && !paused;
const attempts = [];
const writes = [];
const outcomes = new Map();
// 每轮模拟的版权状态可能不同，链接立即过期以覆盖重新取链。
const stream = id => ({ data: [{ code: 200, expi: 0, url: 'https://example.invalid/' + id }] });
const missing = () => ({ data: [{ code: 403, url: null }] });
const resolve = id => {
  attempts.push(id);
  return outcomes.get(id)?.() ?? stream(id);
};
const songs = ['南风', '白露', '小雪', '夏至'].map((name, index) => ({ id: index + 1, name }));
window.__TAURI_INTERNALS__ = { async invoke(cmd, args) {
  switch (cmd) {
    case 'host_capabilities': return { qqMusic: true };
    case 'playback_state_load': return { status: 'empty' };
    case 'playback_state_save': writes.push(args.state); return { saved: true };
    case 'netease_account': return { profile: { userId: 123, nickname: '合成账号' } };
    case 'netease_playlists': return { playlist: [{ id: 1, name: '四季' }], more: false };
    case 'netease_playlist': return { songs, hasMore: false };
    case 'netease_likelist': return { code: 200, ids: [] };
    case 'netease_url': return resolve(args.id);
    case 'netease_recent_add': return { saved: true };
    case 'qq_web_account': return { profile: { userId: '1234', nickname: '合成QQ' } };
    case 'qq_web_playlists': return { playlist: [{ id: '9', name: '月光' }] };
    case 'qq_web_playlist_tracks': return { songs: [{ id: 'Q1', name: '弦月', artists: [], album: {} }], hasMore: false };
    case 'qq_web_resolve': return resolve(args.mid);
    case 'qq_web_logout': return { localCleared: true, remoteRevoked: false };
    case 'qq_web_lyric':
    case 'netease_lyric': return { lrc: { lyric: '' } };
    case 'local_library_folders_get': return [{ id: 'f', name: '本机' }];
    case 'local_library_scan': return { total: 1, truncated: false, unavailableFolderIds: [] };
    case 'local_library_tracks_get': return {
      tracks: [{ id: 'L1', folderId: 'f', title: '黄昏', durationMs: 240000 }],
      total: 1, hasMore: false, scanned: true,
    };
    case 'local_queue_get':
    case 'local_queue_set':
    case 'local_track_lyric': return null;
    case 'local_track_resolve': return { url: 'vesperlocal://localhost/' + args.id };
    default: throw Error('unexpected IPC ' + cmd);
  }
} };
const insert = async name => {
  label('更多操作 · ' + name).click();
  await wait(() => label('临时插播 ' + name), '展开插播菜单');
  label('临时插播 ' + name).click();
};
const back = () => find('.nr-return-song');
const open = async () => {
  label('打开播放队列').click();
  await wait(() => marks().length, '打开队列');
};
const close = async () => {
  label('关闭播放队列').click();
  await wait(() => !marks().length, '关闭队列');
};
try {
  const html = await readFile('dist/index.html', 'utf8');
  const entry = html.match(/<script\b[^>]*\bsrc="([^"]+)"/)[1];
  await import(pathToFileURL('dist/' + entry).href);
  await wait(() => textButton('四季'), '加载网易云歌单');
  textButton('四季').click();
  await wait(() => find('.song'), '加载歌曲');
  dbl(0);
  await wait(() => playing(1), '播放第一首');
  const options = find('.nr-tempo-btn');
  window.matchMedia = () => ({ matches: false });
  options.click();
  await wait(() => find('.nr-mini-popover'), '播放选项');
  assert.equal(document.querySelectorAll('.nr-mini-popover [role=group]').length, 3);
  textButton('1.25×').click();
  textButton('15 分').click();
  await wait(() => options.textContent.includes('1.25× · 15分'), '倍速和定时同时显示');
  textButton('1×').click();
  find('.nr-mini-popover [aria-label="睡眠定时"] button').click();
  await wait(() => !find('.nr-tempo-badge'), '恢复默认播放选项');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => find('.nr-mini-popover[inert]') && document.activeElement === options, '退场立即禁用并归还焦点');
  assert.equal(options.getAttribute('aria-expanded'), 'false');
  options.click();
  await wait(() => find('.nr-mini-popover:not([inert])'), '退场可打断');
  await waitMs(200);
  assert.equal(document.querySelectorAll('.nr-mini-popover').length, 1, '旧退场不卸载重开面板');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => !find('.nr-mini-popover') && document.activeElement === options, '关闭并归还焦点');
  window.matchMedia = () => ({ matches: true });
  options.click();
  await wait(() => find('.nr-mini-popover'), '减少动态效果下仍能打开');
  options.click();
  await waitMs(30);
  assert.equal(find('.nr-mini-popover'), null, '减少动态效果时立即卸载');
  delete window.matchMedia;
  find('.nr-mode-btn').click();
  await wait(() => label('播放模式：列表循环'), '列表循环');
  find('.nr-mode-btn').click();
  await wait(() => label('播放模式：单曲循环'), '单曲循环');
  await open();
  marks()[1].click();
  await wait(() => marked() === 1, '选择收台');
  marks()[1].click();
  await wait(() => marked() < 0 && !find('.nr-cancel-stop'), '再次点同一首可取消');
  marks()[1].click();
  await wait(() => marked() === 1, '重新收台');
  marks()[2].click();
  await wait(() => marked() === 2 && find('.nr-mode-btn').disabled, '替换收台并锁定顺序');
  document.querySelectorAll('.nr-queue-grip')[2]
    .dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  await wait(() => marked() === 1 && marks()[1].title === '取消收台', '拖动后跟随目标');
  end();
  await wait(() => playing(3), '越过单曲循环按调序结果播放');
  end();
  await wait(() => paused && marked() < 0 && notice().includes('已收台'), '播完收台');
  assert.deepEqual(attempts, [1, 3]);
  assert(label('播放模式：单曲循环') && !find('.nr-mode-btn').disabled);

  dbl(0);
  await wait(() => playing(1), '重播');
  marks()[1].click();
  await wait(() => marked() === 1, '设置即将失效的收台曲目');
  outcomes.set(3, missing);
  end();
  await wait(() => paused && notice().includes('收台曲目无法播放'), '失效终点不得自动跳过');
  assert.equal(attempts.at(-1), 3);
  outcomes.delete(3);
  dbl(0);
  await wait(() => playing(1), '重播');
  marks()[2].click();
  await wait(() => marked() === 2, '再次选择');
  document.querySelectorAll('.nr-remove-btn')[2].click();
  await wait(() => marked() < 0 && notice().includes('改为播完本首'), '删除目标安全降级');
  const count = attempts.length;
  end();
  await wait(() => paused && !find('.nr-tempo-badge'), '本首结束');
  assert.equal(attempts.length, count);
  await close();

  dbl(0);
  await wait(() => playing(1) && label('更多操作 · 白露'), '插播入口');
  let finishInsert;
  outcomes.set(2, () => new Promise(done => { finishInsert = done; }));
  await insert('白露');
  await wait(() => finishInsert, '插播解析中');
  dbl(3);
  await wait(() => playing(4), '快速切歌优先');
  finishInsert(stream(2));
  await waitMs(20);
  assert(playing(4) && !back());
  outcomes.delete(2);
  dbl(0);
  await wait(() => playing(1), '回到南风');
  audio().currentTime = 78.625;
  rejectPlay = true;
  await insert('白露');
  await wait(() => playing(1) && notice().includes('插播失败'), '启动失败回滚');
  assert.equal(audio().currentTime, 78.625);
  await insert('白露');
  await wait(() => playing(2) && back(), '同平台插播');
  assert(!label('更多操作 · 南风') && label('收藏 南风 到歌单') && !find('.nr-interlude-btn'), '不允许嵌套插播，只保留收藏');
  assert(back().textContent.includes('1:18'));
  audio().currentTime = 16;
  window.dispatchEvent(new Event('pagehide'));
  await waitMs(20);
  assert(!writes.some(state => state.current?.position === 16), '插播进度不覆盖原队列');
  end();
  await wait(() => playing(1) && !back(), '自然返回');
  assert.equal(audio().currentTime, 78.625);
  assert(label('播放模式：单曲循环'));
  await open();
  assert.deepEqual([...document.querySelectorAll('.queue-song')].map(row => row.textContent.trim()),
    ['1. 南风', '2. 小雪', '3. 夏至']);
  await close();

  find('.play-toggle').click();
  await wait(() => paused, '暂停原曲');
  textButton('本地').click();
  await wait(() => label('更多操作 · 黄昏'), '本地插播入口');
  await insert('黄昏');
  await wait(() => playing('L1') && back(), '跨平台插播本地音频');
  back().click();
  await wait(() => current(1) && !back(), '手动返回');
  assert(paused);
  assert.equal(audio().currentTime, 78.625);

  textButton('QQ 音乐').click();
  await wait(() => textButton('月光'), 'QQ 歌单');
  textButton('月光').click();
  await wait(() => label('更多操作 · 弦月'), 'QQ 插播入口');
  await insert('弦月');
  await wait(() => playing('Q1') && back(), 'QQ 只插播一首');
  outcomes.set(1, missing);
  end();
  await wait(() => paused && back() && notice().includes('原曲暂不可播'), '返回失败保留重试');
  outcomes.delete(1);
  back().click();
  await wait(() => current(1) && !back(), '重试返回');
  assert(paused);
  assert.equal(audio().currentTime, 78.625);

  await insert('弦月');
  await wait(() => playing('Q1') && back(), '重复插播');
  let finish;
  outcomes.set(1, () => new Promise(done => { finish = done; }));
  end();
  await wait(() => finish, '延迟返回');
  find('.song').click();
  await wait(() => playing('Q1') && !back(), '普通点歌优先');
  finish(stream(1));
  await waitMs(30);
  assert(playing('Q1'));
  outcomes.delete(1);

  textButton('本地').click();
  await wait(() => label('更多操作 · 黄昏'), '重新切回本地');
  await insert('黄昏');
  await wait(() => playing('L1') && back(), 'QQ 原曲插播本地');
  textButton('QQ 音乐').click();
  await wait(() => textButton('退出'), '退出入口');
  textButton('退出').click();
  await wait(() => !back(), '注销原账号后丢弃恢复上下文');
  const finalCount = attempts.length;
  end();
  await waitMs(30);
  assert(paused && attempts.length === finalCount);
  assert.equal(document.querySelectorAll('audio').length, 1);
  console.log('通过：按队列条目收台、失效降级、插播还原、暂停、跨平台、旧请求和注销隔离');
} finally {
  dom.window.close();
}
