import { JSDOM } from 'jsdom';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const temp = await mkdtemp(join(tmpdir(), 'prism-suggest-'));
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
dom.window.addEventListener('error', e => console.error('JSDOM ERR:', e.error || e.message));
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
for (const n of [
  'MutationObserver',
  'HTMLElement',
  'HTMLInputElement',
  'Event',
  'FocusEvent',
  'KeyboardEvent',
  'MouseEvent',
]) {
  globalThis[n] = dom.window[n];
}
if (!('oninput' in dom.window.document)) {
  Object.defineProperty(dom.window.document, 'oninput', { value: null, configurable: true });
}

globalThis.__VESPER_SUGGEST_DEBOUNCE_MS__ = 15;

const storage = new Map([['vesper.searchHistory.netease', JSON.stringify(['夜车','海浪','流星','风声','雪山','清晨','晚风','飞鸟'])]]);
Object.defineProperty(dom.window, 'localStorage', {
  configurable: true,
  value: {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: k => storage.delete(k),
  },
});
globalThis.localStorage = dom.window.localStorage;

const neteaseSuggestCalls = [];
const neteaseSearchCalls = [];
const qqSuggestCalls = [];
const qqSearchCalls = [];
let holdSlowQqSuggest = null;

window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => {
    switch (cmd) {
      case 'host_capabilities':
        return { qqMusic: true, globalShortcuts: false, desktopLyric: false, localTrackCover: false };
      case 'window_theme_sync':
        return null;
      case 'playback_state_load':
        return { status: 'empty' };
      case 'playback_state_save':
        return { saved: true };
      case 'netease_account':
        return { profile: { userId: 1, nickname: '联想测试账号' } };
      case 'netease_playlists':
        return { playlist: [], more: false };
      case 'netease_likelist':
        return { ids: [] };
      case 'netease_search_suggest':
        neteaseSuggestCalls.push(args.query);
        return {
          items: [
            { kind: 'song', text: '夜曲', sub: '周杰伦', query: '夜曲 周杰伦' },
            { kind: 'artist', text: '夜光', sub: '歌手', query: '夜光' },
          ],
        };
      case 'netease_search':
        neteaseSearchCalls.push(args.query);
        return {
          result: {
            songs: [{ id: 88, name: args.query, artists: [{ name: '周杰伦' }], album: { name: '精选' }, duration: 210000 }],
            songCount: 1,
          },
        };
      case 'qq_web_account':
        return { profile: { userId: 'qq-1', nickname: 'QQ测试' } };
      case 'qq_web_playlists':
        return { playlist: [], more: null };
      case 'qq_search_suggest':
        qqSuggestCalls.push(args.query);
        if (args.query === '重试' && qqSuggestCalls.length === 1) throw Error('暂时离线');
        if (args.query === '周' && holdSlowQqSuggest) {
          const waiter = holdSlowQqSuggest;
          holdSlowQqSuggest = null;
          return waiter.promise;
        }
        return {
          items: [{ kind: 'song', text: '青花瓷', sub: '周杰伦', query: '青花瓷 周杰伦' }],
        };
      case 'qq_search':
        qqSearchCalls.push(args.query);
        return {
          result: {
            songs: [{ id: 'QQ1', name: args.query, artists: [{ name: '周杰伦' }], album: { name: '我很忙' }, duration: 220000 }],
          },
        };
      case 'local_library_folders_get':
        return [{ id: 'f1', name: '本地目录' }];
      case 'local_library_scan':
        return { total: 1, truncated: false, unavailableFolderIds: [] };
      case 'local_library_tracks_get':
        return {
          tracks: [
            {
              id: 'L1',
              folderId: 'f1',
              title: '城南花已开',
              artist: '三亩地',
              album: '纯音',
              durationMs: 180000,
            },
          ],
          total: 1,
          hasMore: false,
          scanned: true,
        };
      case 'local_queue_get':
        return { ids: [], index: null, position: 0 };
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
const typeText = (input, val) => {
  nativeValueSetter.call(input, val);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

try {
  const built = await build({
    configFile: false,
    logLevel: 'error',
    plugins: [react()],
    build: { outDir: temp, emptyOutDir: false, rollupOptions: { input: resolve('src/main.jsx') } },
  });
  await import(pathToFileURL(join(temp, built.output.find(x => x.type === 'chunk' && x.isEntry).fileName)));

  await wait(() => document.querySelector('.empty-search input') && button('联想测试账号 · 刷新'), '首页大搜索框与账号加载');
  const app = () => document.querySelector('.app');
  const scrim = () => document.querySelector('.nr-search-scrim');
  const sidebar = () => document.querySelector('.library-bar');
  const sidebarInert = () => sidebar().hasAttribute('inert');
  assert.equal(sidebarInert(), false, '未搜索时可使用侧栏');
  let emptyInput = document.querySelector('.empty-search input');

  // 1. 聚焦首页大搜索框：聚光灯高亮 + 全屏模糊遮罩 + 历史联想
  assert(!document.querySelector('.nr-history-row,.nr-suggest-clear-history'));
  emptyInput.focus();
  await wait(() => app().dataset.searchFocus === 'empty', '首页搜索框进入聚光灯态');
  assert.equal(scrim().dataset.open, 'true');
  assert.equal(sidebarInert(), true, '首页搜索期间禁止操作侧栏');
  assert(document.querySelector('.nr-search-host.is-empty.is-spotlight'));
  await wait(() => document.querySelector('.nr-suggest-item')?.textContent.includes('夜车'), '空词聚焦展示历史联想');

  assert.equal(document.querySelectorAll('.nr-suggest-item').length, 8);
  assert.equal(document.querySelectorAll('.nr-suggest-item .nr-suggest-sub').length, 0);
  assert.equal(document.querySelector('.nr-suggest-head span').textContent, '最近搜索');
  assert(document.querySelector('.nr-suggest-clear-history'));

  // 2. IME 输入保护
  emptyInput.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  typeText(emptyInput, 'ye');
  await new Promise(r => setTimeout(r, 35));
  assert.equal(neteaseSuggestCalls.length, 0, 'IME 合成期间不发联想请求');
  typeText(emptyInput, '夜');
  emptyInput.dispatchEvent(new Event('compositionend', { bubbles: true }));
  await wait(() => neteaseSuggestCalls.includes('夜'), 'IME 结束后发网易联想请求');
  await wait(() => document.querySelector('.nr-suggest-mark')?.textContent === '夜', '匹配关键词高亮');

  // 3. 键盘上下选词并回车提交搜索
  emptyInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await wait(() => document.querySelector('.nr-suggest-item.is-selected'), 'ArrowDown 高亮首项');
  emptyInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await wait(() => neteaseSearchCalls.includes('夜曲 周杰伦'), '回车选中联想词并执行搜索');
  await wait(() => app().dataset.searchFocus === 'off', '提交搜索后退出聚光灯模糊');
  assert.equal(scrim().dataset.open, 'false');
  assert.equal(sidebarInert(), false, '提交后恢复侧栏交互');

  // 4. 顶栏搜索框聚焦、Esc 收起、点击遮罩收起
  await wait(() => document.querySelector('.nr-top-search input'), '结果页显示顶栏搜索框');
  const topInput = document.querySelector('.nr-top-search input');
  topInput.focus();
  await wait(() => app().dataset.searchFocus === 'top' && scrim().dataset.open === 'true', '顶栏进入聚光灯态');
  assert.equal(sidebarInert(), true, '顶栏搜索期间禁止操作侧栏');
  topInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => app().dataset.searchFocus === 'off' && scrim().dataset.open === 'false', 'Esc 收起搜索聚焦');
  assert.equal(app().dataset.view, 'library', 'Esc 优先关闭搜索而不误切页面');
  assert.equal(sidebarInert(), false, 'Esc 后恢复侧栏交互');

  topInput.focus();
  await wait(() => app().dataset.searchFocus === 'top', '再次聚焦顶栏');
  scrim().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await wait(() => app().dataset.searchFocus === 'off', '点击模糊遮罩关闭聚焦');
  assert.equal(sidebarInert(), false, '点击遮罩后恢复侧栏交互');

  // 5. QQ 音乐联想与请求去乱序
  button('QQ 音乐').click();
  await wait(() => document.querySelector('.empty-search input'), '切到 QQ 首页');
  const qqInput = document.querySelector('.empty-search input');
  let releaseOldQq;
  holdSlowQqSuggest = {
    promise: new Promise(resolveWaiter => {
      releaseOldQq = resolveWaiter;
    }),
  };
  qqInput.focus();
  typeText(qqInput, '重试');
  await wait(() => qqSuggestCalls.includes('重试'), '第一次联想请求失败');
  typeText(qqInput, '切换');
  await wait(() => qqSuggestCalls.includes('切换'), '改变关键词');
  typeText(qqInput, '重试');
  await wait(() => qqSuggestCalls.filter(q => q === '重试').length === 2, '失败不缓存为空结果');
  await wait(() => document.querySelector('.nr-suggest-item')?.textContent.includes('青花瓷'), '联想恢复');
  typeText(qqInput, '周');
  await wait(() => qqSuggestCalls.includes('周'), '发送慢请求 周');
  assert.equal(document.querySelector('.nr-suggest-empty'), null, '刚发出请求不闪加载');
  await wait(() => document.querySelector('.nr-suggest-empty')?.textContent.trim() === '搜索中…', '慢联想保留进度');
  typeText(qqInput, '周杰');
  await wait(() => qqSuggestCalls.includes('周杰'), '发送新请求 周杰');
  await wait(() => document.body.textContent.includes('青花瓷'), '展示新请求结果');
  assert.equal(document.querySelector('.nr-suggest-empty'), null, '新结果立即替换旧进度');
  releaseOldQq({ items: [{ kind: 'song', text: '旧过期结果', sub: '旧歌手', query: '旧过期结果' }] });
  await new Promise(r => setTimeout(r, 30));
  assert(!document.body.textContent.includes('旧过期结果'), '先发后到的旧联想不得覆盖新结果');
  document.querySelector('.nr-suggest-item').click();
  await wait(() => qqSearchCalls.includes('青花瓷 周杰伦'), '点击 QQ 联想回填并触发搜索');

  // 6. 本地曲库实时匹配联想（零网络请求）
  button('本地').click();
  await wait(() => document.querySelector('.nr-top-search input') && document.body.textContent.includes('城南花已开'), '本地曲库加载');
  const localInput = document.querySelector('.nr-top-search input');
  localInput.focus();
  typeText(localInput, '城南');
  await wait(() => document.querySelector('.nr-suggest-item')?.textContent.includes('城南花已开'), '本地实时联想匹配');

  console.log('通过：搜索聚焦聚光灯/全局模糊遮罩、三源实时联想、IME 防抖去乱序及键盘/遮罩交互');
} finally {
  delete globalThis.__VESPER_SUGGEST_DEBOUNCE_MS__;
  dom.window.close();
  if (resolve(temp).startsWith(resolve(tmpdir(), 'prism-suggest-'))) {
    await rm(temp, { recursive: true, force: true });
  }
}
