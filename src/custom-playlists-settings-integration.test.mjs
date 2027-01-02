import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { dayKey, monday, shiftDay, LISTENING_DAYS_KEY } from './listening-days.js';

const macos = process.argv.includes('--macos');
const localMediaOrigin = macos ? 'vesperlocal://localhost' : 'http://vesperlocal.localhost';
const qqMediaOrigin = macos ? 'vespermedia://localhost' : 'http://vespermedia.localhost';
const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.isTauri = true;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
Object.defineProperty(globalThis, 'localStorage', { value: dom.window.localStorage, configurable: true });
for (const n of ['MutationObserver', 'HTMLElement', 'Event', 'KeyboardEvent', 'MouseEvent', 'Blob']) {
  globalThis[n] = dom.window[n];
}

let paused = true;
const calls = [];
let closeMode = 'ask';
let autostartEnabled = false;
let persistedPlaylists = { version: 1, playlists: [] };
let failPlaylistWrite = false;
const samplePngDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

Object.defineProperty(dom.window.HTMLMediaElement.prototype, 'paused', {
  configurable: true,
  get() {
    return paused;
  },
});
dom.window.HTMLMediaElement.prototype.play = function () {
  paused = false;
  this.dispatchEvent(new Event('play'));
  this.dispatchEvent(new Event('playing'));
  return Promise.resolve();
};
dom.window.HTMLMediaElement.prototype.pause = function () {
  paused = true;
  this.dispatchEvent(new Event('pause'));
};
dom.window.HTMLMediaElement.prototype.load = function () {};

const nativeCallbacks = [];
let maximized = false;
let resizeWindow;
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: 'main' } },
  transformCallback: callback => nativeCallbacks.push(callback),
  invoke: async (cmd, args) => {
    calls.push({ cmd, args });
    switch (cmd) {
      case 'plugin:window|is_maximized':
        return maximized;
      case 'plugin:window|minimize':
      case 'plugin:window|toggle_maximize':
      case 'plugin:window|close':
        return null;
      case 'host_capabilities':
        return {
          qqMusic: true,
          globalShortcuts: !macos,
          desktopLyric: true,
          closeBehavior: !macos,
          appUpdater: true,
          customTitlebar: true,
          autostart: !macos,
          customPlaylistsStorage: true,
          localTrackCover: true,
          feedback: true,
        };
      case 'custom_playlists_load':
        return persistedPlaylists.playlists.length
          ? { status: 'ok', data: persistedPlaylists }
          : { status: 'empty' };
      case 'custom_playlists_save':
        if (failPlaylistWrite) throw new Error('合成写盘失败');
        persistedPlaylists = args.data;
        return { saved: true };
      case 'autostart_get':
        return { enabled: autostartEnabled };
      case 'autostart_set':
        autostartEnabled = Boolean(args.enabled);
        return { enabled: autostartEnabled };
      case 'plugin:event|listen':
        if (args.event === 'tauri://resize') resizeWindow = nativeCallbacks[args.handler - 1];
        return 1;
      case 'plugin:event|unlisten':
        return null;
      case 'playback_state_load':
        return { status: 'empty' };
      case 'playback_state_save':
        return { saved: true };
      case 'close_behavior_get':
        return { mode: closeMode, trayAvailable: true };
      case 'close_behavior_set':
        closeMode = args.mode;
        return null;
      case 'netease_account':
        return { profile: { userId: 101, nickname: '晴岚' } };
      case 'netease_likelist':
        return { code: 200, ids: [] };
      case 'netease_playlists':
        return {
          playlist: [{ id: 10, name: '网易原单', trackCount: 1, creator: { userId: 101 } }],
          more: false,
        };
      case 'netease_playlist':
        return {
          playlist: { id: 10, name: '网易原单', userId: 101, creator: { userId: 101 } },
          songs: [
            {
              id: 501,
              name: '夜车',
              artists: [{ name: '曾轶可' }],
              album: { name: '一只猫的旅行' },
              duration: 210000,
            },
          ],
          total: 1,
          hasMore: false,
        };
      case 'netease_search':
        return {
          result: {
            songs: [
              { id: 501, name: '夜车' },
              { id: 502, name: '夜航' },
              { id: 503, name: '夜曲' },
            ],
            songCount: 3,
          },
        };
      case 'netease_playlist_tracks_op':
        return { code: 200 };
      case 'netease_url':
        return { data: [{ code: 200, url: `https://example.invalid/ne-${args.id}.mp3`, level: 'standard', br: 128000 }] };
      case 'netease_lyric':
        return { lrc: { lyric: '[00:05.00]网易云歌词' } };
      case 'qq_web_account':
        return { profile: { userId: macos ? '1234567890123456' : '888', nickname: 'QQ晴岚' } };
      case 'qq_web_playlists':
        return { playlist: [], more: null };
      case 'qq_search':
        return {
          result: {
            songs: [
              {
                id: 'QQ101',
                mediaMid: 'MID101',
                name: '海浪',
                artists: [{ name: 'december' }],
                album: { name: 'Ocean' },
                duration: 180000,
              },
            ],
            songCount: 1,
          },
        };
      case 'qq_web_resolve':
        return { data: [{ code: 200, url: `${qqMediaOrigin}/qq-${args.mid}.m4a` }] };
      case 'qq_web_lyric':
        return { lrc: { lyric: '[00:05.00]QQ音乐歌词' } };
      case 'local_library_folders_get':
        return [{ id: 'f1', name: '本地无损' }];
      case 'local_library_scan':
        return { total: 1, truncated: false, unavailableFolderIds: [] };
      case 'local_library_tracks_get':
        return {
          tracks: [
            {
              id: 'loc-1',
              folderId: 'f1',
              title: '凌晨录音',
              artist: '城市电台',
              album: 'Demo',
              durationMs: 120000,
            },
          ],
          total: 1,
          hasMore: false,
          scanned: true,
        };
      case 'local_queue_get':
        return { ids: [], index: null, position: 0 };
      case 'local_queue_set':
        return null;
      case 'local_track_resolve':
        return { url: `${localMediaOrigin}/${args.id}.flac` };
      case 'local_track_lyric':
        return '[00:05.00]本地歌词';
      case 'local_track_cover':
        return args.id === 'loc-1' ? samplePngDataUrl : null;
      case 'global_shortcuts_get':
        return { enabled: false, bindings: {} };
      case 'desktop_lyric_get':
        return { enabled: false, locked: false, position: null };
      case 'app_update_config_get':
        return {
          currentVersion: '1.1.0',
          autoCheck: false,
          source: 'github',
          channel: 'stable',
          customMirror: '',
          defaultMirror: 'https://gh-proxy.com/',
          skippedVersion: null,
          skippedVersions: { stable: null, beta: null },
          pubkeyConfigured: true,
        };
      case 'app_update_channel_versions':
        return {
          source: args?.sourceOverride || 'github',
          stableVersion: '1.1.0',
          betaRawVersion: '1.2.0-pre.1',
          betaVersion: '1.2.0-pre.1',
          stableError: null,
          betaError: null,
        };
      case 'feedback_submit':
        if (args?.payload?.title?.includes('模拟失败')) {
          throw Error('反馈服务暂时不可用，请稍后重试');
        }
        return { ok: true, issueNumber: 18 };
      default:
        throw Error('unexpected IPC ' + cmd);
    }
  },
};

const currentMonday = monday(new Date());
window.localStorage.setItem(LISTENING_DAYS_KEY, JSON.stringify({
  [dayKey(currentMonday)]: 65000,
  [dayKey(shiftDay(currentMonday, -7))]: 4398000,
  [dayKey(shiftDay(currentMonday, -26 * 7))]: 25000,
}));
const html = await readFile('dist/index.html', 'utf8');
const file = html.match(/<script\b[^>]*\bsrc="([^"]+)"/)[1];
await import(pathToFileURL(process.cwd() + '/dist/' + file.replace(/^\//, '')));

const wait = async (fn, label) => {
  for (let i = 0; i < 400; i++) {
    const val = fn();
    if (val) return val;
    await new Promise(r => setTimeout(r, 10));
  }
  throw Error('等待跨源歌单/设置页状态超时：' + label + '\n' + document.body.textContent);
};
const buttonByText = text => [...document.querySelectorAll('button')].find(x => x.textContent.trim() === text);
const buttonIncludes = text => [...document.querySelectorAll('button')].find(x => x.textContent.includes(text));
const setInputValue = (input, val) => {
  const proto =
    input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(input, val);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
};

try {
  // 1. 登录并打开网易歌单，新建本机歌单「深夜混音」并加入网易云歌曲
  await wait(() => buttonIncludes('网易原单'), '网易歌单加载');
  buttonIncludes('网易原单').click();
  (await wait(() => document.querySelector('[aria-label="更多操作 · 夜车"]'), '加载网易云歌曲')).click();
  await wait(() => document.querySelector('[aria-label="收藏 夜车 到歌单"]'), '展开夜车收藏菜单');

  document.querySelector('[aria-label="收藏 夜车 到歌单"]').click();
  const newInput = await wait(() => document.querySelector('input[aria-label="新建本机歌单并加入"]'), '收藏弹窗打开');
  setInputValue(newInput, '深夜混音');
  buttonByText('新建并加入').click();
  await wait(() => !document.querySelector('.nr-picker-dialog'), '新建本机歌单并关闭弹窗');
  assert.equal(calls.filter(c => c.cmd === 'netease_playlist_tracks_op').length, 0, '加入本机歌单不应调用网易原接口');

  // 2. 切到 QQ 音乐搜索一首歌并加入「深夜混音」
  buttonByText('QQ 音乐').click();
  await wait(() => buttonIncludes('QQ晴岚'), 'QQ 账号恢复完成');
  const searchInput = await wait(() => document.querySelector('input[placeholder="搜索歌曲、歌手"]'), 'QQ 搜索框就绪');
  setInputValue(searchInput, '海浪');
  await new Promise(r => setTimeout(r, 0));
  searchInput.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await wait(() => document.querySelector('[aria-label="收藏 海浪 到歌单"]'), 'QQ 搜索出结果');
  assert(buttonByText('批量选择'), 'QQ 歌曲列表有批量入口');
  document.querySelector('[aria-label="收藏 海浪 到歌单"]').click();
  const customItem1 = await wait(
    () => [...document.querySelectorAll('.nr-custom-picker-item')].find(x => x.textContent.includes('深夜混音')),
    'QQ 歌曲弹窗出现本机歌单'
  );
  customItem1.click();
  await wait(() => !document.querySelector('.nr-picker-dialog'), 'QQ 歌曲加入完成');

  // 3. 切到本地曲库并加入一首本地歌曲到「深夜混音」
  buttonByText('本地').click();
  await wait(() => document.querySelector('[aria-label="收藏 凌晨录音 到歌单"]'), '本地曲库加载');
  assert(buttonByText('批量选择'), '本地曲库有批量入口');
  document.querySelector('[aria-label="收藏 凌晨录音 到歌单"]').click();
  const customItem2 = await wait(
    () => [...document.querySelectorAll('.nr-custom-picker-item')].find(x => x.textContent.includes('深夜混音')),
    '本地歌曲弹窗出现本机歌单'
  );
  customItem2.click();
  await wait(() => !document.querySelector('.nr-picker-dialog'), '本地歌曲加入完成');
  await wait(
    () => persistedPlaylists.playlists.some(p => p.name === '深夜混音' && p.tracks.length === 3),
    '跨源歌单变更同步落盘到 app_data_dir'
  );

  // 4. 打开「深夜混音」，验证三源统计、歌单内筛选与跨源连续自动切歌（本地 -> QQ -> 网易）
  const customNavBtn = await wait(
    () => [...document.querySelectorAll('.nr-custom-playlist-btn')].find(x => x.textContent.includes('深夜混音')),
    '侧栏显示深夜混音'
  );
  customNavBtn.click();
  await wait(() => document.body.textContent.includes('网易云 1 · QQ 1 · 本地 1'), '显示三源数量统计');

  const customMore = () => document.querySelector('[aria-label="本机歌单更多操作"]');
  assert.equal(document.querySelectorAll('.nr-custom-heading button').length, 2);
  customMore().click();
  await wait(() => buttonByText('重命名'), '歌单管理菜单');
  assert(buttonByText('批量选择') && buttonByText('删除歌单') && !buttonByText('导出备份'));
  buttonByText('重命名').click();
  await wait(() => document.activeElement.getAttribute('aria-label') === '新歌单名称', '焦点进入重命名');
  assert.equal(document.activeElement.value, '深夜混音');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(customMore, 'Esc 取消重命名');
  customMore().click();
  (await wait(() => buttonByText('删除歌单'), '展开删除操作')).click();
  await wait(() => buttonByText('确认删除') && document.activeElement.textContent === '取消', '删除默认焦点在取消');
  document.activeElement.click();
  await wait(customMore, '取消删除，保留歌单');

  const filterInput = document.querySelector('input[aria-label="筛选本机歌单曲目"]');
  setInputValue(filterInput, '没有匹配的歌名');
  await wait(() => !document.querySelector('.row.song') && document.body.textContent.includes('没有匹配的歌曲'), '筛选空态');
  assert(!document.querySelector('.nr-custom-heading .primary'));
  assert(document.querySelector('[aria-label="本机歌单更多操作"]'));
  setInputValue(filterInput, '海浪');
  await wait(() => document.querySelectorAll('.row.song').length === 1, '筛选只留海浪');
  assert(buttonByText('播放筛选结果'));
  setInputValue(filterInput, '');
  await wait(() => document.querySelectorAll('.row.song').length === 3, '清空筛选恢复 3 首');

  const saveCountBeforeMixed = calls.filter(c => c.cmd === 'playback_state_save').length;
  const localSaveBeforeMixed = calls.filter(c => c.cmd === 'local_queue_set').length;

  const audio = document.querySelector('audio');
  document.querySelector('[aria-label="播放本机歌单第一首"]').click();
  await wait(() => audio.src === `${localMediaOrigin}/loc-1.flac`, '第1首本地曲目起播');
  await wait(() => document.querySelector('.app').dataset.view === 'stage', '点播本机歌单自动进入歌词舞台');

  const stage = document.querySelector('.nr-radio-stage');
  const dock = document.querySelector('.nr-dock-island');
  for (const next of [true, false]) {
    maximized = next;
    resizeWindow({ payload: next ? { width: 2000, height: 1092 } : { width: 1350, height: 800 } });
    await wait(() => document.querySelector('.topbar').dataset.maximized === String(next), '同步最大化与还原状态');
    assert(document.querySelector(next ? '[aria-label="还原窗口"]' : '[aria-label="最大化窗口"]'));
    assert.equal(document.querySelector('.nr-radio-stage'), stage);
    assert.equal(document.querySelector('.nr-dock-island'), dock);
    assert.equal(document.querySelector('audio'), audio);
    assert.equal(audio.src, `${localMediaOrigin}/loc-1.flac`);
  }

  document.querySelector('[aria-label="打开播放队列"]').click();
  await wait(() => document.querySelectorAll('.queue-song').length === 3, '混合队列只显示一份');
  assert(!document.querySelector('.nr-queue-sources'));
  assert.match(document.querySelector('#queue-heading').textContent, /深夜混音/);
  document.querySelector('[aria-label="关闭播放队列"]').click();
  await wait(() => !document.querySelector('[aria-label="播放队列"]'), '收起混合队列');

  // 返回曲库后，验证后台连播和底部切歌不会强行拽回舞台
  buttonByText('返回曲库').click();
  await wait(() => document.querySelector('.app').dataset.view === 'library', '返回曲库');
  audio.dispatchEvent(new Event('ended'));
  await wait(() => audio.src === `${qqMediaOrigin}/qq-QQ101.m4a`, '自动跨源连播第2首 QQ 曲目');
  assert.equal(document.querySelector('.app').dataset.view, 'library', '后台连播不应强行拉回舞台');
  audio.dispatchEvent(new Event('ended'));
  await wait(() => audio.src.includes('ne-501.mp3'), '自动跨源连播第3首网易云曲目');
  assert.equal(document.querySelector('.app').dataset.view, 'library', '两次自动切歌后仍停留在曲库');

  assert.equal(
    calls.filter(c => c.cmd === 'playback_state_save').length,
    saveCountBeforeMixed,
    '跨源混合队列播放不应写入单平台持久化'
  );
  assert.equal(
    calls.filter(c => c.cmd === 'local_queue_set').length,
    localSaveBeforeMixed,
    '跨源混合队列播放不应污染本地队列持久化'
  );

  // 5. 切入独立设置页，逐个切换设置分组并验证设置持久化和 Escape 返回不打断唯一 audio
  const navSettingsBtn = document.querySelector('.nr-top-settings-btn');
  navSettingsBtn.click();
  await wait(() => document.querySelector('.nr-settings-page'), '进入独立设置页');
  assert.equal(document.querySelector('.app').dataset.view, 'settings');
  assert.equal(document.querySelectorAll('audio').length, 1);
  assert.equal(paused, false, '进入设置页不能中断播放');
  assert.equal(Boolean(document.querySelector('.nr-win-controls')), true, '桌面窗口显示自定义窗口按钮');
  for (const [label, command] of [['最小化窗口', 'minimize'], ['最大化窗口', 'toggle_maximize'], ['关闭窗口', 'close']]) {
    document.querySelector(`[aria-label="${label}"]`).click();
    await wait(() => calls.some(c => c.cmd === 'plugin:window|' + command), label);
  }

  const backupCard = document.querySelector('[aria-label="选择本机歌单备份文件"]').closest('.nr-settings-card');
  if (macos) {
    assert.equal(document.querySelectorAll('.nr-settings-panel .nr-settings-card').length, 1, '不留空的启动与关闭卡片');
    assert.equal(buttonByText('完全退出并停止播放'), undefined);
    assert.equal(buttonByText('开机自启'), undefined);
    assert.equal(
      calls.some(
        c =>
          c.cmd === 'close_behavior_get' ||
          c.cmd === 'autostart_get'
      ),
      false
    );
    assert(calls.some(c => c.cmd === 'app_update_config_get'), 'macOS 读取更新设置');
    assert(!calls.some(c => c.cmd === 'app_update_check'), '关闭自动检查时不发起检查');
  } else {
    buttonByText('完全退出并停止播放').click();
    await wait(() => closeMode === 'exit', '独立设置页修改关闭行为生效');
    const autostartBtn = buttonByText('开机自启');
    assert(autostartBtn, 'Windows 设置页应显示开机自动启动选项');
    const windowCard = autostartBtn.closest('.nr-settings-card');
    assert.equal(buttonByText('完全退出并停止播放').closest('.nr-settings-card'), windowCard, '启动与关闭共用一张卡片');
    assert.notEqual(windowCard, backupCard, '跨源歌单备份仍独立');
    assert.equal(autostartBtn.getAttribute('aria-pressed'), 'false');
    autostartBtn.click();
    await wait(() => autostartEnabled === true && autostartBtn.getAttribute('aria-pressed') === 'true', '切换开启开机自启');
    buttonByText('关闭（默认）').click();
    await wait(() => autostartEnabled === false && autostartBtn.getAttribute('aria-pressed') === 'false', '切回关闭开机自启');
    assert.equal(buttonByText('完全退出并停止播放').getAttribute('aria-pressed'), 'true', '切换自启不影响关闭行为');
  }

  buttonByText('外观与主题').click();
  await wait(() => document.querySelectorAll('.nr-theme-card').length === 8, '展示 8 套主题预览卡片');

  const themeGrid = document.querySelector('[aria-label="界面主题选择"]');
  const ambientGroup = document.querySelector('[aria-label="环境光强度"]');
  assert.equal(ambientGroup.closest('.nr-settings-card'), themeGrid.closest('.nr-settings-card'), '环境光归入主题卡片');
  assert(!themeGrid.contains(ambientGroup), '强度不是主题单选项');
  buttonByText('柔和').click();
  await wait(() => document.documentElement.dataset.ambient === 'soft', '切换前设为柔和环境光');

  document.querySelector('[data-theme-option="warm"]').click();
  await wait(() => document.documentElement.dataset.theme === 'warm', '切换暖炭玄岩主题');
  assert.equal(document.querySelector('.app').dataset.theme, 'warm');
  assert.equal(document.documentElement.dataset.tone, 'dark');

  document.querySelector('[data-theme-option="crystal"]').click();
  await wait(() => document.documentElement.dataset.theme === 'crystal', '切换白昼冷晶浅色主题');
  assert.equal(document.documentElement.dataset.tone, 'light');

  document.querySelector('[data-theme-option="starlight-blue"]').click();
  await wait(() => document.documentElement.dataset.theme === 'starlight-blue', '切换星夜蓝调主题');
  assert.equal(document.documentElement.dataset.tone, 'dark');

  document.querySelector('[data-theme-option="sakura-mist"]').click();
  await wait(() => document.documentElement.dataset.theme === 'sakura-mist', '切换樱雾初晴浅色主题');
  assert.equal(document.documentElement.dataset.tone, 'light');

  document.querySelector('[data-theme-option="plum-velvet"]').click();
  await wait(() => document.documentElement.dataset.theme === 'plum-velvet', '切换梅绒暮幕主题');
  assert.equal(document.documentElement.dataset.tone, 'dark');

  document.querySelector('[data-theme-option="celadon"]').click();
  await wait(() => document.documentElement.dataset.theme === 'celadon', '切换青瓷汀影浅色主题');
  assert.equal(document.documentElement.dataset.tone, 'light');

  document.querySelector('[data-theme-option="night-radio"]').click();
  await wait(() => document.documentElement.dataset.theme === 'night-radio', '切换深夜雨窗主题');

  document.querySelector('[data-theme-option="obsidian"]').click();
  await wait(() => document.documentElement.dataset.theme === 'obsidian', '切回深空黑曜主题');
  assert.equal(document.documentElement.dataset.tone, 'dark');

  assert.equal(document.documentElement.dataset.ambient, 'soft', '切换主题不重置环境光强度');
  buttonByText('关闭').click();
  await wait(() => document.documentElement.dataset.ambient === 'off', '关闭环境光');
  buttonByText('浓郁').click();
  await wait(() => document.documentElement.dataset.ambient === 'rich', '切换浓郁环境光');

  const storedTheme = JSON.parse(dom.window.localStorage.getItem('vesper.themePrefs.v1'));
  assert.deepEqual(storedTheme, { theme: 'obsidian', ambient: 'rich' });

  buttonByText('播放与听感').click();
  await wait(() => document.body.textContent.includes('起播 / 恢复播放柔和淡入'), '进入播放与听感分组');
  const fadeBtn = [...document.querySelectorAll('.nr-settings-card .nr-shortcut-toggle')][0];
  assert.equal(fadeBtn.textContent.trim(), '已开启');
  fadeBtn.click();
  await wait(() => fadeBtn.textContent.trim() === '已关闭', '关闭柔和淡入');

  const autoStageBtn = document.querySelector('[data-setting-toggle="auto-open-stage"]');
  assert.equal(autoStageBtn.textContent.trim(), '已开启');
  autoStageBtn.click();
  await wait(() => autoStageBtn.textContent.trim() === '已关闭', '关闭点播自动进入歌词舞台');
  const storedAudioPrefs = JSON.parse(dom.window.localStorage.getItem('vesper.audioPrefs.v1'));
  assert.equal(storedAudioPrefs.autoOpenStageOnPlay, false, '设置页开关应持久化 autoOpenStageOnPlay');

  assert(!document.querySelector('.nr-settings-aside').textContent.includes('听歌周报'));
  assert(!document.querySelector('.nr-settings-body').textContent.includes('睡眠定时'));
  document.querySelector('.nr-top-back').click();
  await wait(() => document.querySelector('.app').dataset.view === 'library', '回到个人区');
  buttonByText('听歌周报').click();
  const total = () => Number(document.querySelector('.nr-weekly-total')?.dataset.ms);
  await wait(() => total() === 65000, '本机时长恢复');
  assert.equal(document.querySelectorAll('.nr-weekly-bar').length, 7);
  assert.equal(document.querySelectorAll('.nr-weekly-cell[tabindex="0"]').length, 1);
  const today = document.querySelector('.nr-weekly-cell[aria-current="date"]');
  assert.equal(today.dataset.date, dayKey(new Date()));
  today.focus();
  today.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  assert.equal(document.activeElement.dataset.date, dayKey(shiftDay(new Date(), -7)));
  document.activeElement.click();
  await wait(() => total() === 4398000, '热图日期切换至所在周');
  buttonByText('此前 26 周').click();
  await wait(() => total() === 25000, '半年以前的周报');
  buttonByText('本周').click();
  await wait(() => total() === 65000, '回到本周');
  assert.equal(document.querySelector('audio'), audio);
  assert.equal(paused, false);
  assert.equal(calls.some(c => c.cmd.startsWith('netease_listening_')), false);

  buttonByText('关闭周报').click();
  await wait(() => !document.querySelector('.nr-weekly'), '关闭周报');
  navSettingsBtn.click();
  await wait(() => buttonByText('桌面歌词'), '回到设置');
  buttonByText('桌面歌词').click();
  await wait(() => buttonIncludes('穿透锁定'), '进入桌面歌词分组');
  if (macos) {
    assert.equal(document.querySelectorAll('.nr-settings-aside nav button').length, 7);
    assert.ok(buttonByText('插件'));
  } else {

    buttonByText('全局快捷键').click();
    await wait(() => document.body.textContent.includes('系统级热键响应'), '进入全局快捷键分组');
  }
  buttonIncludes('更新与关于').click();
  await wait(() => document.body.textContent.includes('Vesper v1.1.0'), '进入应用更新分组');

  // 问题反馈分组（Windows 与 macOS 均可用）
  buttonByText('问题反馈').click();
  await wait(() => document.body.textContent.includes('问题反馈与建议'), '进入问题反馈分组');
  buttonByText('播放与音质').click();
  buttonByText('查看内容').click();
  await wait(() => document.body.textContent.includes('Vesper v1.1.0'), '展示脱敏运行环境预览');
  const titleInput = document.querySelector('#nr-feedback-title');
  const descInput = document.querySelector('#nr-feedback-desc');
  setInputValue(titleInput, 'a');
  setInputValue(descInput, '太短');
  buttonByText('发送反馈').click();
  await wait(() => document.body.textContent.includes('标题至少需要 2 个字符'), '本地长度校验拦截无效提交');
  assert.equal(calls.filter(c => c.cmd === 'feedback_submit').length, 0);

  setInputValue(titleInput, 'QQ 无损回退测试反馈');
  setInputValue(descInput, '在设置页提交一条完整的问题反馈用于验证前后端联调。');
  buttonByText('发送反馈').click();
  await wait(() => document.body.textContent.includes('已登记为 #18'), '成功提交反馈并展示 Issue 编号');
  const fbCall = calls.filter(c => c.cmd === 'feedback_submit').at(-1);
  assert.equal(fbCall.args.payload.category, 'playback');
  assert.equal(fbCall.args.payload.includeEnv, true);
  assert.equal(fbCall.args.payload.context.theme, 'obsidian');

  setInputValue(titleInput, '模拟失败反馈提交');
  setInputValue(descInput, '再次提交以测试网络或服务失败时保留内容并展示错误提示。');
  buttonByText('发送反馈').click();
  await wait(() => document.body.textContent.includes('反馈服务暂时不可用，请稍后重试'), '提交失败时显示错误提示');

  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(() => document.querySelector('.app').dataset.view === 'library', '按 Escape 返回曲库');
  assert.equal(paused, false, '退出设置页仍继续播放');

  // 关闭开关后，再次在曲库点播应停留在曲库不自动跳转舞台
  document.querySelector('[aria-label="播放本机歌单第一首"]').click();
  await wait(() => audio.src.includes('loc-1.flac'), '关闭自动进舞台后再次点播');
  assert.equal(document.querySelector('.app').dataset.view, 'library', '关闭自动进舞台开关后点播停留在曲库');

  const startBatch = async () => {
    document.querySelector('[aria-label="本机歌单更多操作"]')?.click();
    (await wait(() => buttonByText('批量选择'), '显示批量入口')).click();
    await wait(() => buttonByText('加入歌单 (0)')?.disabled, '零首时禁用加入');
  };
  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const checkedSongs = () => [...document.querySelectorAll('.row.song[aria-checked="true"]')]
    .map(row => row.getAttribute('aria-label'));
  const selectSong = (name, shiftKey = false) => {
    document.querySelector(`.row.song[role="checkbox"][aria-label="${name}"]`)
      .dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey }));
  };
  const openBatchPicker = async count => {
    (await wait(() => buttonByText(`加入歌单 (${count})`), '批量加入按钮显示数量')).click();
    return wait(() => {
      const dialog = document.querySelector('.nr-picker-dialog');
      return dialog?.textContent.includes(`已选 ${count} 首歌曲`) && dialog;
    }, '打开批量收藏弹窗');
  };
  const waitBatchComplete = () => wait(() =>
    !document.querySelector('.nr-picker-dialog, .nr-batch-toolbar'), '提交后关闭弹窗并退出多选');
  const neteaseEdits = () => calls.filter(c => c.cmd === 'netease_playlist_tracks_op');

  await startBatch();
  buttonByText('全选当前页').click();
  let picker = await openBatchPicker(3);
  assert(!picker.textContent.includes('网易云自建歌单'), '跨源选择只显示本机歌单');
  setInputValue(picker.querySelector('input'), '跨源批量备份');
  buttonByText('新建并加入').click();
  await waitBatchComplete();
  assert.equal(neteaseEdits().length, 0);
  await wait(() => persistedPlaylists.playlists.find(p => p.name === '跨源批量备份')?.tracks.length === 3,
    '新建批量歌单已经落盘');

  buttonByText('网易云').click();
  const neSearch = await wait(() => document.querySelector('input[aria-label="搜索歌曲、歌手"]'), '网易云搜索框');
  setInputValue(neSearch, '夜');
  await new Promise(r => setTimeout(r, 0));
  neSearch.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  (await wait(() => document.querySelector('[aria-label="更多操作 · 夜曲"]'), '加载三首网易云搜索结果')).click();
  await wait(() => document.querySelector('[aria-label="收藏 夜曲 到歌单"]'), '夜曲可收藏');
  escape();
  await wait(() => !document.querySelector('.nr-action-menu:not([hidden])'), '退出曲目菜单');
  await startBatch();
  const srcBeforeSelecting = audio.src;
  selectSong('夜车');
  await wait(() => checkedSongs().length === 1, '单击选中一首');
  assert.deepEqual(checkedSongs(), ['夜车']);
  selectSong('夜曲', true);
  await wait(() => checkedSongs().length === 3, 'Shift 选择闭区间');
  assert.deepEqual(checkedSongs(), ['夜车', '夜航', '夜曲']);
  assert.equal(audio.src, srcBeforeSelecting, '多选行点击不能触发播放');
  buttonByText('取消全选').click();
  await wait(() => checkedSongs().length === 0, '全部取消');
  buttonByText('全选当前页').click();
  picker = await openBatchPicker(3);
  assert(picker.textContent.includes('网易云自建歌单'));
  [...picker.querySelectorAll('.nr-custom-picker-item')].find(item => item.textContent.includes('深夜混音')).click();
  await waitBatchComplete();
  await wait(() => document.body.textContent.includes('已加入 2 首 · 跳过重复 1 首'), '显示准确的重复统计');
  await wait(() => persistedPlaylists.playlists.find(p => p.name === '深夜混音')?.tracks.length === 5,
    '已有本机歌单的批量加入已经落盘');
  assert.equal(neteaseEdits().length, 0);

  await startBatch();
  selectSong('夜航');
  await wait(() => checkedSongs().length === 1, '选中网易云第一首');
  selectSong('夜曲', true);
  picker = await openBatchPicker(2);
  escape();
  await wait(() => !document.querySelector('.nr-picker-dialog'), '第一次 Escape 只关闭弹窗');
  assert.deepEqual(checkedSongs(), ['夜航', '夜曲']);
  picker = await openBatchPicker(2);
  picker.querySelector('.nr-picker-item').click();
  await waitBatchComplete();
  assert.deepEqual(neteaseEdits(), [
    { cmd: 'netease_playlist_tracks_op', args: { op: 'add', pid: 10, trackIds: [502, 503] } },
  ]);
  await wait(() => document.body.textContent.includes('已加入 2 首到「网易原单」'), '显示网易云批量加入结果');

  await startBatch();
  selectSong('夜车');
  picker = await openBatchPicker(1);
  assert.match(picker.querySelector('.nr-picker-item').textContent, /3 首/, '网易云歌单数量增加 2 首');
  escape();
  await wait(() => !document.querySelector('.nr-picker-dialog'), '关闭批量弹窗');
  escape();
  await wait(() => !document.querySelector('.nr-batch-toolbar'), '再按 Escape 退出多选');
  await startBatch();
  selectSong('夜车');
  await wait(() => checkedSongs().length === 1, '切平台前存在选中项');
  buttonByText('QQ 音乐').click();
  await wait(() => !document.querySelector('.nr-batch-toolbar'), '切换平台退出多选');
  buttonByText('网易云').click();
  await startBatch();
  assert.deepEqual(checkedSongs(), [], '切回平台时选中状态已清空');
  buttonByText('完成').click();
  await wait(() => !document.querySelector('.nr-batch-toolbar'), '完成按钮退出多选');

  // Exercise the real Settings import and retry affordances, not just the persistence hook.
  document.querySelector('.nr-top-settings-btn').click();
  (await wait(() => buttonByText('常规与数据'), '回到歌单备份设置')).click();
  const importInput = await wait(
    () => document.querySelector('input[aria-label="选择本机歌单备份文件"]'),
    '显示歌单导入输入'
  );
  const importList = {
    id: 'test-pending-import', name: '待保存备份', createdAt: 1, updatedAt: 1,
    tracks: [{ provider: 'netease', id: 123456, name: '备份单曲', artists: [], album: '', duration: 1000, addedAt: 1 }],
  };
  failPlaylistWrite = true;
  Object.defineProperty(importInput, 'files', {
    configurable: true,
    value: [{ text: async () => JSON.stringify({ version: 1, playlists: [importList] }) }],
  });
  importInput.dispatchEvent(new Event('change', { bubbles: true }));
  const retryPlaylist = await wait(() => buttonByText('重试歌单同步'), '写盘失败时提供可操作的重试');
  assert.match(document.querySelector('.nr-settings-page [role="alert"]').textContent, /本机歌单写入失败/);
  assert(!document.querySelector('.nr-settings-page').textContent.includes('已导入 1 个歌单'));
  assert(!persistedPlaylists.playlists.some(p => p.id === importList.id));
  failPlaylistWrite = false;
  retryPlaylist.click();
  await wait(() => persistedPlaylists.playlists.some(p => p.id === importList.id), '重试后导入歌单已落盘');
  await wait(() => !buttonByText('重试歌单同步'), '写盘成功后移除失败提示');

  console.log(`通过：${macos ? 'macOS' : 'Windows'} 顶栏、三源自动连播、独立设置页、主题切换和批量加入歌单、导入写盘重试`);
} finally {
  dom.window.close();
}
