import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const tick = () => new Promise(done => setTimeout(done, 10));
const wait = async (condition, label) => {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await tick();
  }
  throw Error('等待超时：' + label + '\n' + document.body.textContent);
};
const track = (id, name) => ({ id, name, artists: [], album: { name: '测试专辑' }, duration: 1000 });
const qq = ['A', 'B', 'C'].map(id => track(id, 'QQ ' + id));
const qqPage1 = [track('P1', 'QQ 第一页'), track('P2', 'QQ 第二页')];
const qqPage2 = [track('P2', 'QQ 第二页'), track('P3', 'QQ 点播曲')];
const netease = [1, 2, 3, 4, 5, 6].map(id => track(id, '网易曲 ' + id));
const largePage = page => Array.from({ length: 100 }, (_, i) =>
  track(page * 100 + i, '大歌单曲 ' + (page * 100 + i)));
const pendingQqFirst = deferred();
const pendingQqThird = deferred();
const pendingQqLogout = deferred();
const pendingNeteaseSecond = deferred();
const pendingNeteaseThird = deferred();
const pendingNeteaseStream = deferred();
const requested = [];
const saves = [];

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = window.document;
globalThis.localStorage = window.localStorage;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
for (const name of ['MutationObserver', 'HTMLElement', 'Event']) globalThis[name] = window[name];
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
localStorage.setItem('vesper.audioPrefs.v1', JSON.stringify({ autoOpenStageOnPlay: false }));

let plays = 0;
let qqSignedIn = true;
let qqPageOneCalls = 0;
const media = window.HTMLMediaElement.prototype;
media.load = function () {};
media.pause = function () { this.dispatchEvent(new Event('pause')); };
media.play = function () {
  plays++;
  this.dispatchEvent(new Event('play'));
  this.dispatchEvent(new Event('playing'));
  return Promise.resolve();
};
const stream = id => ({ data: [{ code: 200, url: 'https://example.invalid/' + id }] });
window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => {
    switch (cmd) {
      case 'playback_state_load': return { status: 'empty' };
      case 'playback_state_save': saves.push(args.state); return { saved: true };
      case 'netease_account': return { profile: { userId: 101, nickname: '网易测试账号' } };
      case 'netease_playlists':
        return { playlist: [
          { id: 11, name: '网易分页' },
          { id: 12, name: '网易另一歌单' },
          { id: 13, name: '网易大歌单' },
          { id: 14, name: '网易超大快照' },
        ] };
      case 'netease_playlist':
        requested.push(['netease', args.id, args.page]);
        if (args.id === 12) return { songs: [track(7, '网易另一首')], hasMore: false, total: 1 };
        if (args.id === 13) return { songs: largePage(args.page), hasMore: true, total: 1100 };
        if (args.id === 14) {
          const songs = args.page === 1
            ? [track(8, '快照首曲')]
            : largePage(11).map(item => ({ ...item, artists: Array(30).fill({ name: '测'.repeat(500) }) }));
          return { songs, hasMore: true, total: 200 };
        }
        if (args.page === 1) return { songs: netease.slice(0, 4), hasMore: false, total: 6 };
        if (args.page === 2) return pendingNeteaseSecond.promise;
        if (args.page === 3) return pendingNeteaseThird.promise;
        throw Error('不应请求该网易页码');
      case 'netease_url':
        return args.id === 4 ? pendingNeteaseStream.promise : stream(args.id);
      case 'netease_lyric':
      case 'qq_web_lyric': return { lrc: { lyric: '' } };
      case 'qq_web_account': return { profile: qqSignedIn ? { userId: '202', nickname: 'QQ 测试账号' } : null };
      case 'qq_web_playlists': return { playlist: [{ id: '21', name: 'QQ 调度' }, { id: '22', name: 'QQ 分页' }], more: false };
      case 'qq_web_playlist_tracks':
        requested.push(['qqmusic', args.id, args.page]);
        if (args.id === '21') return { songs: qq, hasMore: false };
        if (args.page === 1 && ++qqPageOneCalls === 1) return { songs: qqPage1, hasMore: null };
        if (args.page === 1) return pendingQqFirst.promise;
        if (args.page === 2) return { songs: qqPage2, hasMore: true };
        if (args.page === 3) return pendingQqThird.promise;
        throw Error('不应请求该 QQ 页码');
      case 'qq_web_resolve': return stream(args.mid);
      case 'qq_web_logout':
        await pendingQqLogout.promise;
        qqSignedIn = false;
        return { localCleared: true, remoteRevoked: true };
      default: throw Error('意外 IPC：' + cmd);
    }
  },
};

const button = text => [...document.querySelectorAll('button')].find(node => node.textContent.trim() === text);
const control = label => document.querySelector(`button[aria-label="${label}"]`);
const mode = label => control('播放模式：' + label);
const current = () => document.querySelector('footer .current b')?.textContent;
const libraryTrack = name => [...document.querySelectorAll('.song')].find(row => row.textContent.includes(name));
const queueTrack = name => [...document.querySelectorAll('.queue-song')].find(row => row.textContent.includes(name));
const activeRow = () => document.querySelector('.queue-song[aria-current="true"]');
const queueNames = () => [...document.querySelectorAll('.queue-song .nr-queue-title-line > span:first-child')]
  .map(node => node.textContent.trim().replace(/^\d+\. /, ''));
const openList = async name => {
  await wait(() => button(name), name);
  button(name).click();
};
const openQueue = async name => {
  control('打开播放队列').click();
  await wait(() => queueTrack(name), '打开播放队列');
};
const closeQueue = async () => {
  control('关闭播放队列').click();
  await wait(() => !control('关闭播放队列'), '关闭播放队列');
};
const pickQq = async name => {
  await wait(() => libraryTrack(name), name);
  libraryTrack(name).click();
  await wait(() => current() === name, 'QQ 点播 ' + name);
};

try {
  const html = await readFile('dist/index.html', 'utf8');
  const entry = html.match(/<script\b[^>]*\bsrc="([^"]+)"/)[1];
  await import(pathToFileURL(resolve('dist', entry.replace(/^\//, ''))));
  await openList('网易分页');
  await wait(() => control('从本页首曲播放'), '网易播放歌单');
  control('从本页首曲播放').click();
  await wait(() => plays === 1 && requested.some(row => row.join(':') === 'netease:11:2'), '首页起播和后台请求');
  assert.equal(current(), '网易曲 1');

  control('打开播放队列').focus();
  await openQueue('网易曲 1');
  assert.deepEqual(queueNames(), ['网易曲 1', '网易曲 2', '网易曲 3', '网易曲 4']);
  const drawerTrigger = control('打开播放队列');
  const drawer = document.querySelector('.queue-overlay');
  assert.equal(document.activeElement, control('关闭播放队列'), '打开时焦点进入队列');
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => drawer.hasAttribute('inert'), '退出中的抽屉立即停止交互');
  assert.equal(document.activeElement, drawerTrigger, '关闭时立刻归还焦点');
  drawerTrigger.click();
  await wait(() => document.activeElement === control('关闭播放队列') && !drawer.hasAttribute('inert'),
    '打断退出后复用抽屉，无不可交互帧');
  await new Promise(done => setTimeout(done, 240));
  assert.equal(document.querySelector('.queue-overlay'), drawer, '旧退出计时不得卸载已重新打开的抽屉');
  control('移除 网易曲 3').click();
  await wait(() => !queueTrack('网易曲 3'), '删除旧曲');
  assert(control('将 网易曲 4 设为下一首播放').matches('.nr-queue-actions .nr-row-act'));
  control('将 网易曲 4 设为下一首播放').click();
  await wait(() => queueNames()[1] === '网易曲 4', '插播重排');
  queueTrack('网易曲 4').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true }));
  pendingNeteaseSecond.resolve({ songs: [netease[1], netease[2], netease[4]], hasMore: true });
  await wait(() => queueTrack('网易曲 5') && requested.some(row => row.join(':') === 'netease:11:3'), '去重追加第二页');
  assert.equal(current(), '网易曲 1', '新曲地址仍在请求时保持当前曲');
  pendingNeteaseStream.resolve(stream(4));
  await wait(() => current() === '网易曲 4', '在途切歌完成');
  assert.deepEqual(queueNames(), ['网易曲 1', '网易曲 4', '网易曲 2', '网易曲 5']);
  assert.match(activeRow().textContent, /网易曲 4/);
  await wait(() => saves.some(state => state.normalQueue?.tracks.length === 4 && state.normalQueue.index === 1 &&
    state.normalQueue.tracks.at(-1).id === 5), '补全后保存正确索引');
  await closeQueue();

  // Run the actual transition hook with a controllable clock for its WAAPI completion.
  const sheet = document.createElement('style');
  sheet.textContent = await readFile('src/styles/night-radio.css', 'utf8');
  document.head.append(sheet);
  const effects = [];
  HTMLElement.prototype.animate = function () {
    const { promise, resolve, reject } = deferred();
    promise.catch(() => {});
    const effect = { target: this, finished: promise, finish: resolve, cancel: reject };
    effects.push(effect);
    return effect;
  };
  const app = document.querySelector('.app');
  const main = document.querySelector('.lw-library');
  const sidebar = document.querySelector('.library-bar');
  const dock = document.querySelector('.nr-dock-island');
  const surface = document.querySelector('.nr-dock-transition-surface');
  const audio = document.querySelector('audio');
  const playingSrc = audio.src;
  dock.getBoundingClientRect = () => ({ top: 700, bottom: 768, width: 1100, height: 68 });
  assert.equal(app.dataset.playing, 'true');
  await openList('网易另一歌单');
  await wait(() => libraryTrack('网易另一首'), '切走至另一歌单');
  assert.equal(effects.some(effect => main.contains(effect.target)), false, '切歌单不能动画化曲库交互面');
  const assertLibraryInteractive = () => {
    assert.equal(app.dataset.view, 'library');
    assert.equal(app.dataset.libraryVisible, 'true');
    assert.notEqual(getComputedStyle(main).display, 'none');
    assert.notEqual(getComputedStyle(sidebar).display, 'none');
    assert.equal(main.hasAttribute('inert'), false);
    assert.equal(sidebar.hasAttribute('inert'), false);
    const row = libraryTrack('网易另一首');
    assert.equal(getComputedStyle(row).visibility, 'visible');
    assert.equal(getComputedStyle(row).pointerEvents, 'auto');
    assert.doesNotMatch(getComputedStyle(row.parentElement).animation, /\b(both|forwards)\b/);
    row.click();
  };
  assertLibraryInteractive();
  await wait(() => libraryTrack('网易另一首').classList.contains('picked'), '右侧行仍可选中');
  assert.equal(audio.src, playingSrc);
  const toggleStage = () => document.querySelector(app.dataset.view === 'stage' ? '.nr-top-back' : '.nr-current-trigger').click();
  const latestShape = () => effects.filter(effect => effect.target === surface).at(-1);
  toggleStage();
  await wait(() => latestShape(), '进入舞台时启动胶囊转场');
  latestShape().finish();
  await wait(() => app.dataset.libraryVisible === 'false', '舞台展开结束');
  assert.equal(getComputedStyle(main).display, 'none');
  assert.equal(getComputedStyle(sidebar).display, 'none');
  toggleStage();
  await wait(() => app.dataset.view === 'library', '舞台返回曲库');
  const interrupted = latestShape();
  document.querySelector('.nr-top-settings-btn').click();
  await wait(() => app.dataset.view === 'settings' && !document.querySelector('.nr-radio-stage'), '转场途中打开设置必须卸载退场舞台');
  interrupted.finish();
  assert(document.querySelector('.nr-top-settings-btn').disabled);
  document.querySelector('.nr-top-back').click();
  await wait(() => app.dataset.view === 'library', '从设置返回曲库');
  assertLibraryInteractive();
  toggleStage();
  await wait(() => app.dataset.view === 'stage', '再次进入舞台');
  latestShape().cancel();
  await wait(() => app.dataset.libraryVisible === 'false', '入场动画被取消后解除舞台的 inert');
  assert.equal(document.querySelector('.nr-radio-stage').hasAttribute('inert'), false);
  toggleStage();
  await wait(() => app.dataset.view === 'library', '再次返回曲库');
  latestShape().cancel();
  await wait(() => !document.querySelector('.nr-radio-stage'), '退场动画被取消后卸载舞台');
  assertLibraryInteractive();
  assert.equal(document.querySelector('audio'), audio);
  assert.equal(audio.src, playingSrc);
  assert.equal(app.dataset.playing, 'true');
  for (const playing of [false, true]) {
    if (playing) await audio.play();
    else audio.pause();
    await wait(() => app.dataset.playing === String(playing), '同步播放态');
    await openList('网易分页');
    await wait(() => libraryTrack('网易曲 1'), '切回原歌单');
    await openList('网易另一歌单');
    await wait(() => libraryTrack('网易另一首'), '再次打开另一歌单');
    assertLibraryInteractive();
    assert.equal(audio.src, playingSrc);
  }
  sheet.remove();
  delete HTMLElement.prototype.animate;
  pendingNeteaseThird.resolve({ songs: [netease[5]], hasMore: true });
  await openQueue('网易曲 4');
  assert.deepEqual(queueNames(), ['网易曲 1', '网易曲 4', '网易曲 2', '网易曲 5']);
  assert.equal(requested.some(row => row.join(':') === 'netease:11:4'), false);
  await closeQueue();

  await openList('网易大歌单');
  await wait(() => libraryTrack('大歌单曲 100'), '大歌单第一页');
  control('从本页首曲播放').click();
  await wait(() => requested.some(row => row.join(':') === 'netease:13:10'), '大歌单补至 1000 首');
  window.dispatchEvent(new Event('pagehide'));
  await wait(() => saves.some(state => state.normalQueue?.tracks.length === 1000), '保存 1000 首');
  assert.equal(requested.some(row => row.join(':') === 'netease:13:11'), false);

  await openQueue('大歌单曲 100');
  const queueList = document.querySelector('.queue-list');
  const now = activeRow();
  let rowTop = 0;
  let jump = null;
  const scrollQueue = top => {
    queueList.scrollTop = top;
    queueList.dispatchEvent(new Event('scroll'));
  };
  Object.defineProperty(queueList, 'clientHeight', { value: 320 });
  Object.defineProperty(now.parentElement, 'offsetTop', { get: () => rowTop });
  Object.defineProperty(now.parentElement, 'offsetHeight', { value: 54 });
  queueList.scrollTo = options => { jump = options; scrollQueue(options.top); };
  const returnControl = () => control('回到正在播放');
  const playsBeforeJump = plays;
  const sourceBeforeJump = audio.src;
  assert.match(now.textContent, /大歌单曲 100/);
  scrollQueue(70);
  await tick();
  assert.equal(returnControl(), null, '刚滑出视区不出现');
  scrollQueue(450);
  await wait(() => returnControl()?.dataset.direction === 'up', '上方显示当前封面');
  queueTrack('大歌单曲 110').click();
  await wait(() => queueTrack('大歌单曲 110').parentElement.classList.contains('picked'), '保留手动选择');
  assert.equal(activeRow(), now);
  const grip = queueTrack('大歌单曲 110').parentElement.querySelector('.nr-queue-grip');
  queueList.getBoundingClientRect = () => ({ top: 0, bottom: 320 });
  grip.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientY: 130 }));
  window.dispatchEvent(new window.MouseEvent('pointermove', { clientY: 150 }));
  await wait(() => queueList.classList.contains('is-dragging'), '开始队列拖动');
  assert.equal(returnControl(), null, '拖动时隐藏封面');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  await wait(() => returnControl()?.dataset.direction === 'up', '取消拖动后恢复');
  returnControl().click();
  await wait(() => jump && !returnControl(), '点击仅滚动回当前曲');
  assert.deepEqual(jump, { top: 0, behavior: 'smooth' });
  assert.equal(document.activeElement, now, '焦点移交给当前歌曲');
  assert.equal(plays, playsBeforeJump);
  assert.equal(audio.src, sourceBeforeJump);
  assert(queueTrack('大歌单曲 110').parentElement.classList.contains('picked'));

  // Stub only measurements so both offscreen directions and reduced motion use the real drawer.
  rowTop = 600;
  scrollQueue(0);
  await wait(() => returnControl()?.dataset.direction === 'down', '下方显示当前封面');
  window.matchMedia = () => ({ matches: true });
  returnControl().click();
  await wait(() => !returnControl(), '减少动态效果时直接返回');
  assert.deepEqual(jump, { top: 467, behavior: 'instant' });
  delete window.matchMedia;
  assert.equal(plays, playsBeforeJump);
  await closeQueue();
  button('QQ 音乐').click();
  await wait(() => button('QQ 音乐').getAttribute('aria-pressed') === 'true', '切换至其他来源');
  control('打开播放队列').click();
  await wait(() => control('关闭播放队列'), '打开其他来源的队列');
  assert.equal(returnControl(), null, '当前歌曲来自其他来源时不出现');
  assert.equal(button('正在浏览 · QQ 音乐').getAttribute('aria-pressed'), 'true');
  assert.equal(queueNames().length, 0);
  await closeQueue();
  toggleStage();
  await wait(() => app.dataset.view === 'stage', '跨源展开舞台');
  assert.equal(document.querySelector('.nr-current-trigger, .nr-upnext-strip'), null);
  assert(document.querySelector('.nr-stage-summary').textContent.includes('网易云'));
  await openQueue('大歌单曲 100');
  assert.equal(button('正在听 · 网易云').getAttribute('aria-pressed'), 'true');
  control('将 大歌单曲 104 设为下一首播放').click();
  await wait(() => queueNames()[1] === '大歌单曲 104', '跨源重排播放队列');
  control('移除 大歌单曲 104').click();
  await wait(() => queueNames().length === 999 && !control('移除 大歌单曲 104'), '跨源移除');
  button('清空队列').click();
  await wait(() => button('确认清空'), '清空需要确认');
  button('正在浏览 · QQ 音乐').click();
  await wait(() => !button('确认清空') && !queueNames().length, '切换队列撤销确认');
  button('正在听 · 网易云').click();
  await wait(() => queueNames().length === 999, '回到已编辑的网易队列');
  button('清空队列').click();
  await wait(() => button('确认清空'), '再次确认');
  assert.match(document.querySelector('#clear-queue-title').textContent, /清空网易云队列/);
  button('确认清空').click();
  await wait(() => !queueNames().length && !document.querySelector('audio').hasAttribute('src'), '清空所见的播放队列');
  await closeQueue();
  if (app.dataset.view === 'stage') toggleStage();
  button('网易云').click();
  await wait(() => button('网易云').getAttribute('aria-pressed') === 'true', '切回网易云');

  await openList('网易超大快照');
  await wait(() => libraryTrack('快照首曲'), '超大快照首曲');
  control('从本页首曲播放').click();
  await wait(() => requested.some(row => row.join(':') === 'netease:14:2'), '尝试补全超大快照');
  await openQueue('快照首曲');
  assert.deepEqual(queueNames(), ['快照首曲']);
  assert.equal(requested.some(row => row.join(':') === 'netease:14:3'), false);
  await closeQueue();

  button('QQ 音乐').click();
  await openList('QQ 调度');
  await pickQq('QQ C');
  mode('顺序播放').click();
  await wait(() => mode('列表循环'), 'QQ 支持列表循环');
  await wait(() => saves.some(state => state.provider === 'qqmusic' && state.mode === 'list-loop'), 'QQ 列表循环持久化');
  control('下一首').click();
  await wait(() => current() === 'QQ A', 'QQ 列表循环从末首回到首曲');
  mode('列表循环').click();
  await wait(() => mode('单曲循环'), 'QQ 单曲循环');
  mode('单曲循环').click();
  await wait(() => mode('随机播放'), 'QQ 随机');
  await pickQq('QQ C');
  control('下一首').click();
  await wait(() => current() !== 'QQ C', 'QQ 随机末首可点下一首');
  const next = current();
  control('上一首').click();
  await wait(() => current() === 'QQ C', '随机上一首回到刚才播放的末首');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true }));
  await wait(() => current() === next, 'QQ 随机末首可用快捷键沿前进栈切歌');
  document.querySelector('audio').dispatchEvent(new Event('ended'));
  await wait(() => current() !== next, '自动续播也使用随机调度');

  await openList('QQ 分页');
  await wait(() => libraryTrack('QQ 第一页'), 'QQ 第一页');
  button('歌单下一页').click();
  await pickQq('QQ 点播曲');
  await wait(() => qqPageOneCalls === 2, '高页起播后回补第一页');
  await openQueue('QQ 点播曲');
  assert.deepEqual(queueNames(), ['QQ 第二页', 'QQ 点播曲']);
  pendingQqFirst.resolve({ songs: qqPage1, hasMore: null });
  await wait(() => queueTrack('QQ 第一页') && requested.some(row => row.join(':') === 'qqmusic:22:3'), '跳过已加载起始页，继续第三页');
  assert.deepEqual(queueNames(), ['QQ 第二页', 'QQ 点播曲', 'QQ 第一页']);
  assert.match(activeRow().textContent, /QQ 点播曲/);
  assert.equal(requested.filter(row => row.join(':') === 'qqmusic:22:2').length, 1);
  await closeQueue();
  button('退出').click();
  pendingQqThird.resolve({ songs: [track('P4', '退出后的旧曲')], hasMore: true });
  await tick();
  assert.equal(requested.some(row => row.join(':') === 'qqmusic:22:4'), false, '退出请求在途时即停止补全');
  pendingQqLogout.resolve();
  await wait(() => !document.querySelector('audio').hasAttribute('src') &&
    document.body.textContent.includes('已退出登录'), '完成 QQ 退出');
  assert.equal(saves.some(state => state.queue?.tracks.some(item => item.id === 'P4')), false);
  console.log('通过：播放与暂停切歌单、舞台转场打断与取消、QQ 列表循环与随机按钮/快捷键、历史回退、双平台后台补全、队列编辑和过期响应隔离');
} finally {
  dom.window.close();
}
