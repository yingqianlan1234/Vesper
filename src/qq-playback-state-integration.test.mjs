const activateSong=el=>{const active=document.querySelector('.provider-switch button[aria-pressed="true"]');if(active?.textContent.trim()==='网易云')el.dispatchEvent(new window.MouseEvent('dblclick',{bubbles:true}));else el.click();};
import {JSDOM} from 'jsdom';import {build} from 'vite';import react from '@vitejs/plugin-react';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {pathToFileURL} from 'node:url';import assert from 'node:assert/strict';
const temp=await mkdtemp(join(tmpdir(),'qq-persist-test-'));const track={id:'MID1',name:'合成QQ曲目',artists:['合成歌手'],album:'合成',duration:120000,mediaMid:'FILE1'};const qq={version:1,provider:'qqmusic',accountId:'1234567890123456',queue:{tracks:[track],index:0,source:'playlist'},position:17,mode:'shuffle',volume:.4,muted:true};const netease={version:1,provider:'netease',accountId:'200',normalQueue:{tracks:[{id:1,name:'合成网易曲目',artists:[],album:'',duration:120000}],index:0,source:'playlist'},fmQueue:null,current:{kind:'normal',index:0,position:12},mode:'sequential',volume:1,muted:false};
const wait=async(f)=>{for(let i=0;i<400;i++){if(f())return;await new Promise(r=>setTimeout(r,10))}throw Error('等待超时')};let dom;

async function verifyProgressSaves(saves) {
 const audio = document.querySelector('audio');
 const bridge = window.__TAURI_INTERNALS__;
 const invoke = bridge.invoke;
 const originalTimeout = globalThis.setTimeout;
 const timers = [];
 const drain = () => new Promise(resolve => setImmediate(resolve));
 let failNetease = false;

 window.dispatchEvent(new Event('pagehide'));
 await drain();
 globalThis.setTimeout = (run, delay, ...args) => {
  if (delay !== 3000) return originalTimeout(run, delay, ...args);
  return timers.push(() => run(...args));
 };
 bridge.invoke = async (cmd, args) => {
  const result = await invoke(cmd, args);
  if (failNetease && cmd === 'playback_state_save' && args.state.provider === 'netease') {
   failNetease = false;
   throw Error('合成保存失败');
  }
  return result;
 };

 const tick = async (position, changeVolume = false) => {
  const start = saves.length;
  audio.currentTime = position;
  audio.dispatchEvent(new Event('timeupdate'));
  if (changeVolume) audio.volume = 0.5;
  audio.dispatchEvent(new Event('timeupdate'));
  assert.equal(timers.length, 1, '同一窗口内只安排一次保存');
  timers.pop()();
  await drain();
  const writes = saves.slice(start);
  assert.equal(writes.find(write => write.markCurrent)?.state.position, position);
  return writes.map(write => write.state.provider);
 };

 try {
  assert.deepEqual(await tick(20), ['qqmusic'], '进度按播放来源保存，即使正在浏览网易云');
  failNetease = true;
  assert.deepEqual(await tick(21, true), ['qqmusic', 'netease'], '音量变更应合并为全量保存');
  assert.deepEqual(await tick(22), ['qqmusic', 'netease'], '下次进度保存应重试失败的网易云快照');
  assert.deepEqual(await tick(23), ['qqmusic'], '重试成功后，后台队列恢复为按需保存');
  console.log('通过：双平台进度保存仅调用当前来源的 IPC，合并设置变更与保存失败仍会刷新对应队列');
 } finally {
  bridge.invoke = invoke;
  globalThis.setTimeout = originalTimeout;
 }
}

try{const built=await build({configFile:false,logLevel:'error',plugins:[react()],build:{outDir:temp,emptyOutDir:false,rollupOptions:{input:resolve('src/main.jsx')}}});const entry=pathToFileURL(join(temp,built.output.find(x=>x.type==='chunk'&&x.isEntry).fileName)).href;dom=new JSDOM('<div id="root"></div>',{url:'http://localhost'});globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.isTauri=true;Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});for(const n of ['MutationObserver','HTMLElement','Event'])globalThis[n]=dom.window[n];let plays=0;const saves=[];dom.window.HTMLMediaElement.prototype.pause=function(){this.dispatchEvent(new Event('pause'))};dom.window.HTMLMediaElement.prototype.load=function(){};dom.window.HTMLMediaElement.prototype.play=function(){plays++;this.dispatchEvent(new Event('loadedmetadata'));this.dispatchEvent(new Event('play'));this.dispatchEvent(new Event('playing'));return Promise.resolve()};window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{switch(cmd){case 'host_capabilities':return {qqMusic:true,globalShortcuts:false,desktopLyric:false,closeBehavior:false,appUpdater:false,customTitlebar:false};case 'playback_state_load':return args?.provider==='last'?{status:'ok',provider:'qqmusic'}:{status:'ok',state:args?.provider==='qqmusic'?qq:netease};case 'playback_state_save':saves.push(args);return {saved:true};case 'qq_web_account':return {profile:{userId:'1234567890123456',nickname:'合成微信用户'}};case 'qq_web_playlists':return {playlist:[],more:null};case 'netease_account':return {profile:{userId:'200',nickname:'合成网易用户'}};case 'netease_playlists':return {playlist:[{id:1,name:'合成网易歌单'}],more:false};case 'netease_playlist':return {songs:[{id:1,name:'合成网易曲目',artists:[],album:{name:'合成'}}],hasMore:false};case 'netease_url':return {data:[{code:200,url:'https://example.invalid/audio'}]};case 'netease_lyric':return {lrc:{lyric:''}};case 'qq_web_resolve':return {data:[{code:200,url:'vespermedia://localhost/SYNTHETIC'}]};case 'qq_web_lyric':return {lrc:{lyric:''}};default:throw Error('unexpected '+cmd)}}};await import(entry+'?qq-restore');await wait(()=>document.querySelector('footer .current b')?.textContent==='合成QQ曲目');assert.equal(plays,0);assert.equal(document.querySelector('audio').muted,true);await wait(()=>document.querySelector('input[aria-label="播放进度"]').value==='17');await wait(()=>document.body.textContent.includes('合成网易用户'));assert.equal(document.querySelector('footer .current b').textContent,'合成QQ曲目');const platformButton=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t);platformButton('QQ 音乐').click();await wait(()=>platformButton('QQ 音乐').getAttribute('aria-pressed')==='true');
assert.match(document.querySelector('button.nr-resume').textContent, /合成QQ曲目.*0:17.*继续播放/);
platformButton('网易云').click();await wait(()=>platformButton('网易云').getAttribute('aria-pressed')==='true');
assert.equal(document.querySelector('button.nr-resume'), null, '网易云首页不能显示 QQ 续播入口');
assert.equal(document.querySelector('audio').volume,.4);assert.equal(document.querySelector('audio').muted,true);document.querySelector('.play-toggle').click();await wait(()=>plays===1);assert.equal(document.querySelector('audio').currentTime,17);await wait(()=>saves.some(s=>s.state.provider==='qqmusic'&&s.markCurrent)&&saves.some(s=>s.state.provider==='netease'));const qqSave=saves.find(s=>s.state.provider==='qqmusic').state,netSave=saves.find(s=>s.state.provider==='netease').state;assert.equal(qqSave.accountId,qq.accountId);assert.deepEqual([qqSave.mode,qqSave.volume,qqSave.muted],['shuffle',.4,true]);assert.deepEqual([netSave.mode,netSave.volume,netSave.muted],['sequential',1,false]);assert(!JSON.stringify(saves).includes('vespermedia:'));assert.equal(document.querySelectorAll('audio').length,1);
 await verifyProgressSaves(saves);
 await wait(()=>platformButton('合成网易歌单'));platformButton('合成网易歌单').click();await wait(()=>document.querySelector('.song'));activateSong(document.querySelector('.song'));await wait(()=>plays===2);assert.equal(document.querySelector('audio').volume,1);assert.equal(document.querySelector('audio').muted,false);assert(platformButton('顺序播放'));console.log('通过：macOS 模拟微信会话、QQ 来源启动恢复、账号隔离及主动播放定位');}finally{delete globalThis.isTauri;dom?.window.close();if(resolve(temp).startsWith(resolve(tmpdir(),'qq-persist-test-')))await rm(temp,{recursive:true,force:true})}

const raceTemp=await mkdtemp(join(tmpdir(),'qq-restore-race-'));let raceDom;let resolveRestore;
try {
 const built=await build({configFile:false,logLevel:'error',plugins:[react()],build:{outDir:raceTemp,emptyOutDir:false,rollupOptions:{input:resolve('src/main.jsx')}}});
 const entry=pathToFileURL(join(raceTemp,built.output.find(x=>x.type==='chunk'&&x.isEntry).fileName)).href;
 raceDom=new JSDOM('<div id="root"></div>',{url:'http://localhost'});globalThis.window=raceDom.window;globalThis.document=raceDom.window.document;Object.defineProperty(globalThis,'navigator',{value:raceDom.window.navigator,configurable:true});for(const n of ['MutationObserver','HTMLElement','Event'])globalThis[n]=raceDom.window[n];
 raceDom.window.HTMLMediaElement.prototype.pause=function(){this.dispatchEvent(new Event('pause'))};raceDom.window.HTMLMediaElement.prototype.load=function(){};let playCalls=0;raceDom.window.HTMLMediaElement.prototype.play=function(){playCalls++;return Promise.resolve()};
 const delayedRestore=new Promise(resolve=>{resolveRestore=resolve});let qqRestoreStarted=false;
 window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{switch(cmd){case 'playback_state_load':if(args?.provider==='last')return {status:'empty'};if(args?.provider==='qqmusic'){qqRestoreStarted=true;return delayedRestore}return {status:'empty'};case 'netease_account':return {profile:{userId:'200',nickname:'合成网易用户'}};case 'netease_playlists':return {playlist:[{id:1,name:'合成网易歌单'}],more:false};case 'netease_playlist':return {songs:[{id:2,name:'合成新曲目',artists:[{name:'合成歌手'}],album:{name:'合成专辑'}}],hasMore:false};case 'netease_url':throw Error('合成播放拒绝');case 'netease_lyric':return {lrc:{lyric:''}};case 'qq_web_account':return {profile:{userId:'1234567890123456',nickname:'合成QQ用户'}};case 'qq_web_playlists':return {playlist:[],more:null};case 'qq_search':return {result:{songs:[{id:'NEW1',name:'合成新曲目',artists:[{name:'合成歌手'}],album:{name:'合成专辑'}}],songCount:1},hasMore:false};case 'qq_web_resolve':throw Error('合成播放拒绝');case 'qq_web_lyric':return {lrc:{lyric:''}};case 'playback_state_save':return {saved:true};default:throw Error('unexpected '+cmd)}}};
 await import(entry+'?qq-race');const button=t=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===t);await wait(()=>button('合成网易歌单'));button('QQ 音乐').click();await wait(()=>qqRestoreStarted);button('网易云').click();await wait(()=>button('合成网易歌单'));button('合成网易歌单').click();await wait(()=>document.querySelector('.song'));activateSong(document.querySelector('.song'));await wait(()=>document.body.textContent.includes('合成播放拒绝'));
 resolveRestore({status:'ok',state:qq});await new Promise(r=>setTimeout(r,80));assert.notEqual(document.querySelector('footer .current b')?.textContent,'合成QQ曲目','过时 QQ 快照不得覆盖用户的失败选歌操作');assert.equal(playCalls,0);console.log('通过：延迟 QQ 恢复期间用户选歌失败后旧快照失效');
} finally {raceDom?.window.close();if(resolve(raceTemp).startsWith(resolve(tmpdir(),'qq-restore-race-')))await rm(raceTemp,{recursive:true,force:true})}
