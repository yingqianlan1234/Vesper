import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const dom = new JSDOM('<div id="root"></div>', {url:'http://localhost'});
for (const key of ['window','document','localStorage','MutationObserver','HTMLElement','Event','MouseEvent','navigator'])
  Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true});
window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
window.HTMLDialogElement.prototype.close = function () { this.open = false; };
window.HTMLMediaElement.prototype.play = async function () { this.dispatchEvent(new Event('playing')); };
window.HTMLMediaElement.prototype.pause = function () {};
window.HTMLMediaElement.prototype.load = function () {};
localStorage.setItem('vesper.audioPrefs.v1', JSON.stringify({autoOpenStageOnPlay:false}));
const calls = [];
let finishQQ;
let neteaseAttempts = 0;
window.__TAURI_INTERNALS__ = {async invoke(cmd,args) {
  if (cmd === 'netease_account' || cmd === 'qq_web_account') return {profile:{userId:1,nickname:'测试账号'}};
  if (cmd === 'netease_playlists' || cmd === 'qq_web_playlists') return {playlist:[],more:false};
  if (cmd === 'qq_search') return new Promise(resolve => { finishQQ = resolve; });
  if (cmd === 'netease_search') {
    if (++neteaseAttempts === 1) throw Error('暂时断开');
    return {result:{songs:[{id:1,name:'网易云结果'}]}};
  }
  if (cmd === 'source_plugin_download') {
    if (args.audio) return new Uint8Array([1,2]).buffer;
    return readFile(args.url.endsWith('.json') ? 'plugins/index.json' : 'plugins/examples/itunes.js');
  }
  if (cmd === 'source_plugin_run') {
    calls.push(args.method);
    if (args.method === 'source') return true;
    if (args.method === 'playlist' && !args.input.id) return [{id:'jazz',name:'爵士钢琴'}];
    if (args.method === 'lyrics') return '[00:00.00]测试歌词';
    if (args.method === 'playback-url') return 'https://example.org/audio';
    return [{id:1,name:args.input.query || 'Blue in Green',artists:['Miles Davis'],album:'Kind of Blue',duration:30000}];
  }
  return {};
}};
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
const find = selector => document.querySelector(selector);
const button = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);
async function wait(fn) {
  for (let i=0;i<240;i++) { const value=fn(); if (value) return value; await delay(10); }
  throw Error('超时 '+fn+' '+document.body.textContent.slice(0,500));
}
try {
  const html = await readFile('dist/index.html','utf8');
  await import(pathToFileURL(process.cwd()+'/dist'+html.match(/<script[^>]+src="([^"]+)"/)[1]));
  (await wait(() => find('.nr-top-settings-btn'))).click();
  (await wait(() => button('插件'))).click();
  const file = await wait(() => find('.plugin-settings input[type=file]'));
  const local = await readFile('plugins/examples/itunes.js');
  Object.defineProperty(file,'files',{value:[{size:local.length,arrayBuffer:async () => local}]});
  file.dispatchEvent(new Event('change',{bubbles:true}));
  await wait(() => button('确认安装'));
  find('.plugin-settings dialog button').click();
  await wait(() => !button('确认安装'));
  assert.deepEqual(calls,[]);
  (await wait(() => button('加载清单'))).click();
  (await wait(() => button('安装'))).click();
  const confirm = await wait(() => button('确认安装'));
  assert.deepEqual(calls,[]);
  confirm.click();
  (await wait(() => button('停用'))).click();
  await wait(() => !find('.plugin-opt'));
  (await wait(() => button('启用'))).click();
  await wait(() => find('.plugin-opt'));
  find('.nr-top-back').click();
  await delay(350);
  // 未访问过插件平台时也能从聚合结果直接取链。
  find('.aggregate-toggle').click();
  await wait(() => find('.aggregate-toggle[aria-pressed=true]'));
  const allInput = find('.nr-top-search input');
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(allInput,'All Blues');
  allInput.dispatchEvent(new Event('input',{bubbles:true}));
  await delay(30);
  allInput.closest('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  const pluginRow = await wait(() => find('.aggregate-group .song'));
  assert.match(pluginRow.textContent,/All Blues/);
  assert.match(document.body.textContent,/剩余 1 个音源/);
  assert.match(document.body.textContent,/暂时断开/);
  find('.aggregate-group .nr-soft-btn').click();
  await wait(() => document.body.textContent.includes('网易云结果'));
  assert.equal(calls.filter(method => method === 'search').length,1);
  finishQQ({result:{songs:[]}});
  await wait(() => document.body.textContent.includes('已完成 · 3 个音源'));
  assert.deepEqual(JSON.parse(localStorage.getItem('vesper.searchHistory.all')),['All Blues']);
  assert.equal(localStorage.getItem('vesper.searchHistory.netease'),null);
  pluginRow.click();
  await wait(() => calls.includes('playback-url') && find('audio')?.src.startsWith('blob:'));
  find('.aggregate-toggle').click();
  await wait(() => !find('.aggregate-group'));
  assert.equal(find('.nr-top-search input').value,'');
  console.log('通过：全部搜索分批返回、单源重试、独立历史和首次访问插件直接播放');
  find('.nr-tuner-trigger').click();
  await delay(20);
  find('.plugin-opt').click();
  (await wait(() => button('爵士钢琴'))).click();
  const row = await wait(() => find('.song'));
  assert.match(row.textContent,/Blue in Green/);
  const input = find('input[placeholder="搜索歌曲、歌手"]');
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input,'So What');
  input.dispatchEvent(new Event('input',{bubbles:true}));
  await delay(30);
  input.closest('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  await wait(() => find('.song')?.textContent.includes('So What'));
  find('.song').click();
  await wait(() => find('audio')?.src.startsWith('blob:'));
  await wait(() => calls.includes('lyrics'));
  for (const key of ['search','playlist','lyrics','playback-url']) assert.ok(calls.includes(key),key);
  find('.nr-top-settings-btn').click();
  (await wait(() => find('.plugin-settings') && button('删除'))).click();
  (await wait(() => button('确认删除'))).click();
  await wait(() => !find('.plugin-opt'));
  await wait(() => !find('audio').hasAttribute('src'));
  assert.deepEqual(JSON.parse(localStorage.getItem('vesper.sourcePlugins.v1')),[]);
  console.log('通过：模拟 IPC 市场安装前确认、启停删除、平台菜单、歌单搜索共用歌曲行、歌词和播放 Blob');
} finally { dom.window.close(); }
