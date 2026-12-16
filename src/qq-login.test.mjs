const activateSong=el=>{const active=document.querySelector('.provider-switch button[aria-pressed="true"]');if(active?.textContent.trim()==='网易云')el.dispatchEvent(new window.MouseEvent('dblclick',{bubbles:true}));else el.click();};
import {JSDOM} from 'jsdom';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const script = await readFile(new URL('../src-tauri/src/qq_login_window.js', import.meta.url), 'utf8');
const qq = 'https://xui.ptlogin2.qq.com/cgi-bin/xlogin?style=33';
const wx = 'https://open.weixin.qq.com/connect/qrconnect#wechat_redirect';
const connect = 'https://graph.qq.com/oauth2.0/authorize';
const native = await readFile(new URL('../src-tauri/src/qq_web_auth.rs', import.meta.url), 'utf8');
assert.match(native, /initialization_script_for_all_frames\(script\)/);
assert.doesNotMatch(native.slice(native.indexOf('fn login_pages'), native.indexOf('fn allowed_navigation')), /pt_no_auth|xui\.ptlogin2|s_url/);
assert.doesNotMatch(script, /location\.(reload|replace|assign)|window\.open|document\.cookie|__TAURI__/);
for (const url of [connect, 'https://graph.qq.com/oauth2.0/show', 'https://ssl.ptlogin2.graph.qq.com/check_sig',
  'https://y.qq.com/portal/wx_redirect.html', 'https://y.qq.com/n/ryqq_v2/profile', connect]) {
  const page = new JSDOM('<button>官方确认</button>', { url, runScripts: 'outside-only' });
  const { window } = page;
  const { document } = window;
  await new Promise(resolve => window.addEventListener('load', resolve));
  for (let i = 0; i < 2; i++) window.eval('(' + script + ')')(connect, wx);
  assert.equal(document.querySelectorAll('#vesper-login-host').length, 1);
  assert.equal(document.querySelector('button').disabled, false);
  if (url.startsWith('https://graph.qq.com')) {
    assert.equal(document.querySelectorAll('#vesper-login a').length, 1);
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const signal = (origin, data, source = frame.contentWindow) =>
      window.dispatchEvent(new window.MessageEvent('message', { origin, source, data }));
    const origin = new URL(qq).origin;
    signal('https://example.org', 'vesper-card-open');
    signal(origin, 'vesper-card-open', window);
    assert(!frame.hasAttribute('data-vesper-card'));
    signal(origin, 'vesper-card-open');
    assert(frame.hasAttribute('data-vesper-card'));
    signal(origin, 'vesper-card-close');
    assert(!frame.hasAttribute('data-vesper-card'));
  } else if (!url.includes('profile')) assert.match(document.body.textContent, /正在确认/);
  window.close();
}
for (const [url, target, label] of [[qq, wx, '切换到微信'], [wx, connect, '切换到 QQ'], ['https://y.qq.com/portal/wx_redirect.html', null]]) {
  const page = new JSDOM('<div id="official">官方登录</div>', { url, runScripts: 'outside-only' });
  const { document } = page.window;
  const original = document.querySelector('#official');
  page.window.eval('(' + script + ')')(connect, wx);
  await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve));
  const link = document.querySelector('#vesper-login a');
  if (target) {
    assert.equal(link.href, target);
    assert.equal(link.textContent, label);
    assert.equal(document.title, '登录 QQ 音乐');
  } else assert.equal(link, null);
  assert(original.isConnected);
  page.window.close();
}
// JSDOM has no layout, modal top layer or canvas renderer.
for (const [url, embedded] of [[qq, false], [wx, false], [qq, true]]) {
  const page = new JSDOM('<div>密码登录 意见反馈</div>', { url, runScripts: 'outside-only' });
  const { window } = page;
  const { document } = window;
  const signals = [];
  if (embedded) {
    const parent = { postMessage: (...args) => signals.push(args) };
    page.reconfigure({ windowTop: parent });
    window.parent = parent;
    window.sessionStorage.setItem('vesper-scan', '1');
  }
  let dialog, drawn;
  window.HTMLDialogElement.prototype.showModal = function () {
    dialog = this;
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage(img) { drawn = img; } });
  const computed = window.getComputedStyle;
  window.getComputedStyle = el => el === dialog ? { display: 'grid' } : computed(el);
  window.eval('(' + script + ')')(connect, wx);
  await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve));
  assert.equal(dialog, undefined);
  const img = document.createElement('img');
  if (url === qq) img.id = 'qrlogin_img';
  else img.className = 'qrcode';
  Object.defineProperties(img, { naturalWidth: { value: 96 }, naturalHeight: { value: 96 } });
  img.getBoundingClientRect = () => ({ width: 96, height: 96 });
  document.body.append(img);
  await Promise.resolve();
  assert.equal(drawn, img);
  assert.equal(dialog.open, true);
  if (embedded) {
    assert.equal(dialog.querySelector('a'), null);
    assert.deepEqual(signals, [['vesper-card-open', 'https://graph.qq.com']]);
  } else assert.equal(dialog.querySelector('a').href, url === qq ? wx : connect);
  assert.equal(document.images.length, 1);
  assert.equal(dialog.querySelector('p').textContent, embedded ? '请扫码继续 QQ 音乐授权' : url === qq ? '用手机 QQ 扫一扫' : '用微信扫一扫');
  assert.match(dialog.getRootNode().querySelector('style').textContent, /prefers-reduced-motion:no-preference[^]*card-in 200ms/);
  const status = document.createElement('div');
  status.id = url === qq ? 'qrlogin_step2' : 'wx_after_scan';
  status.getBoundingClientRect = img.getBoundingClientRect;
  document.body.append(status);
  await Promise.resolve();
  const canvas = dialog.querySelector('canvas');
  assert(dialog.open && canvas.hidden);
  assert.match(dialog.querySelector('p').textContent, /已扫码/);
  img.remove();
  status.remove();
  await Promise.resolve();
  assert(dialog.open && canvas.hidden);
  document.body.append(img);
  await Promise.resolve();
  assert(dialog.open && canvas.hidden);
  assert.match(dialog.querySelector('p').textContent, /正在确认/);
  img.dispatchEvent(new window.Event('load'));
  assert(dialog.open && !canvas.hidden);
  assert.match(dialog.querySelector('p').textContent, /继续/);
  status.id = url === qq ? 'qr_invalid' : 'wx_after_timeout';
  document.body.append(status);
  await Promise.resolve();
  assert.equal(dialog.open, false);
  status.remove();
  await Promise.resolve();
  assert.equal(dialog.open, true);
  if (embedded) {
    const verification = document.createElement('iframe');
    verification.getBoundingClientRect = img.getBoundingClientRect;
    document.body.append(verification);
    await Promise.resolve();
    assert.equal(dialog.open, false);
    assert.deepEqual(signals.at(-1), ['vesper-card-close', 'https://graph.qq.com']);
    verification.remove();
    await Promise.resolve();
    assert(dialog.open);
    dialog.dispatchEvent(new window.Event('cancel'));
  } else dialog.querySelector('button').click();
  window.eval('(' + script + ')')(connect, wx);
  img.dispatchEvent(new window.Event('load'));
  assert.equal(dialog.open, false);
  assert(img.isConnected);
  page.window.close();
}
const temp=await mkdtemp(join(tmpdir(),'qq-login-test-'));const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost'});
globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.isTauri=true;Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});for(const n of ['MutationObserver','HTMLElement','Event'])globalThis[n]=dom.window[n];
const originalTimer=globalThis.setTimeout;globalThis.setTimeout=(fn,ms,...args)=>originalTimer(fn,ms===2500?25:ms,...args);
let scenario,checks=0;let account=null;const calls=[];const resolveArgs=[];
window.__TAURI_INTERNALS__={invoke:async(command,args)=>{calls.push(command);switch(command){case 'host_capabilities':return {qqMusic:true,globalShortcuts:false,desktopLyric:false,closeBehavior:false};case 'netease_account':return {profile:null};case 'qq_web_account':return {profile:account};case 'qq_playback_diagnostic':return {enabled:true,diagnostic:{stage:'接口响应',session_fields:true,session_validity:'本地结构有效，服务端未知',session_expiry:'未知',upstream_identity_match:'未知',uses_login:true,request_complete:true,business_code:104003,valid_url:false,generation_match:true,media_mid_present:true,media_mid_matches_song_mid:false,failure:'未获得有效播放地址'}};case 'qq_web_login_open':return {opened:true};case 'qq_web_login_complete':
  if(scenario==='closed')return {closed:true};
  if(scenario==='error')throw Error('验证失败');
  if(++checks===1)return {pending:true};account={userId:'123',nickname:'合成 QQ 用户'};return {profile:account};case 'qq_web_login_cancel':return {cancelled:true};case 'qq_web_playlists':return {playlist:[{id:'1',name:'合成 QQ 歌单',coverImgUrl:'https://y.gtimg.cn/synthetic.jpg'}],more:null};case 'qq_daily_songs':return {items:[{id:'DAILY1',name:'合成 QQ 每日曲目',mediaMid:'MEDDAILY1'}]};case 'qq_recommended_new_songs':return {items:[{id:'NEW1',name:'合成 QQ 推荐新歌',artists:[{name:'新歌歌手'}],album:{name:'新歌专辑',picUrl:'https://y.gtimg.cn/music/photo_new/T002R300x300M000NEW1.jpg'},duration:180000,mediaMid:'MEDNEW1',vip:true}]};case 'qq_recommended_playlists':return {items:[{id:'888',name:'合成 QQ 推荐歌单',coverImgUrl:'https://qpic.y.qq.com/rec.jpg',creator:{nickname:'QQ 推荐官'}}]};case 'qq_web_lyric':return {lrc:{lyric:'[00:01]合成歌词'}};case 'qq_web_resolve':resolveArgs.push(args);if(args?.level==='lossless')return {data:[{code:200,url:'vespermedia://localhost/SYNTHETIC',level:'exhigh',br:320000}]};return {data:[{code:200,url:'vespermedia://localhost/SYNTHETIC',level:'standard'}]};case 'qq_web_playlist_tracks':return {songs:[{id:'MID1',name:'合成 QQ 曲目',artists:[{name:'合成歌手'}],album:{name:'合成专辑'},duration:123000}],hasMore:null,total:null};case 'qq_web_logout':account=null;return {localCleared:true,remoteRevoked:false};default:throw Error('unexpected IPC '+command)}}};
dom.window.HTMLMediaElement.prototype.play=function(){this.dispatchEvent(new Event('play'));this.dispatchEvent(new Event('playing'));return Promise.resolve()};dom.window.HTMLMediaElement.prototype.pause=function(){};dom.window.HTMLMediaElement.prototype.load=function(){};
const wait=async(fn)=>{for(let i=0;i<400;i++){if(fn())return;await new Promise(r=>originalTimer(r,10));}throw Error('等待模拟界面超时')};const button=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t);
try{const built=await build({configFile:false,logLevel:'error',plugins:[react()],build:{outDir:temp,emptyOutDir:false,rollupOptions:{input:resolve('src/main.jsx')}}});await import(pathToFileURL(join(temp,built.output.find(x=>x.type==='chunk'&&x.isEntry).fileName)));
 await wait(()=>button('QQ 音乐'));button('QQ 音乐').click();await wait(()=>button('扫码登录 QQ 音乐'));
 const schedule=window.setTimeout;
 let expire;
 window.setTimeout=(fn,ms,...args)=>{
   if(ms===180000) expire=fn;
   return schedule(fn,ms,...args);
 };
 for (const [mode,notice] of [['closed','登录窗口已关闭'],['error','验证失败'],['timeout','登录超时']]) {
   scenario=mode;
   expire=null;
   button('扫码登录 QQ 音乐').click();
   await wait(()=>button('检查登录状态') && expire);
   if(mode==='timeout') expire();
   else button('检查登录状态').click();
   await wait(()=>!document.querySelector('.qq-auth-dialog') && button('扫码登录 QQ 音乐') && document.querySelector('.nr-login-notice')?.textContent.includes(notice));
 }
 assert.equal(calls.filter(x=>x==='qq_web_login_cancel').length,2);
 scenario=null;
 window.setTimeout=schedule;
 button('扫码登录 QQ 音乐').click();await wait(()=>button('检查登录状态'));await wait(()=>document.activeElement===button('检查登录状态'));const authDialog=document.querySelector('.qq-auth-dialog');assert.equal(authDialog.getAttribute('aria-modal'),'true');const cancelAuth=[...authDialog.querySelectorAll('button')].find(x=>x.textContent==='取消');cancelAuth.focus();const tab=new dom.window.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true});cancelAuth.dispatchEvent(tab);assert(tab.defaultPrevented);assert.equal(document.activeElement,button('检查登录状态'));assert(calls.includes('qq_web_login_open'));button('检查登录状态').click();await wait(()=>authDialog.textContent.includes('正在等待手机确认'));await wait(()=>button('合成 QQ 用户 · 刷新'));assert.equal(checks,2);assert(!authDialog.isConnected);assert.equal(document.querySelector('.nr-login-notice')?.textContent,'已登录 QQ 音乐');assert(!document.body.textContent.includes('QQ 账号已验证'));assert(!calls.includes('qq_playback_diagnostic'));button('QQ 播放诊断：关').click();await wait(()=>button('QQ 播放诊断：开'));assert(document.body.textContent.includes('104003'));button('QQ 播放诊断：开').click();await wait(()=>button('QQ 播放诊断：关'));await wait(()=>button('合成 QQ 歌单'));assert.equal(button('合成 QQ 歌单').querySelector('img').src,'https://y.gtimg.cn/synthetic.jpg');button('合成 QQ 歌单').click();await wait(()=>document.body.textContent.includes('合成 QQ 曲目'));assert(button('歌单下一页'));await wait(()=>document.querySelector('.nr-tempo-btn'));document.querySelector('.nr-tempo-btn').click();await wait(()=>button('无损 SQ'));assert(document.body.textContent.includes('QQ 音乐默认音质'));button('无损 SQ').click();await wait(()=>button('无损 SQ')?.getAttribute('aria-pressed')==='true');document.querySelector('.nr-tempo-btn').click();await wait(()=>!document.querySelector('.nr-mini-popover'));activateSong(document.querySelector('.song'));await wait(()=>document.querySelector('audio').src.startsWith('vespermedia://localhost/'));assert(calls.includes('qq_web_resolve'));assert.deepEqual(resolveArgs.at(-1),{mid:'MID1',mediaMid:null,level:'lossless'});await wait(()=>document.querySelector('.app').dataset.view==='stage');document.querySelector('.nr-tempo-btn').click();await wait(()=>button('按当前音质重载本首'));assert(document.body.textContent.includes('当前播放：极高'));button('按当前音质重载本首').click();await wait(()=>resolveArgs.length>=2);document.querySelector('.nr-tempo-btn').click();await wait(()=>button('标准'));button('标准').click();document.querySelector('.nr-tempo-btn').click();await wait(()=>!document.querySelector('.nr-mini-popover'));button('网易云').click();await wait(()=>button('网易云').getAttribute('aria-pressed')==='true');assert(document.querySelector('audio').src.startsWith('vespermedia://localhost/'));button('QQ 音乐').click();await wait(()=>button('退出'));assert.equal(document.querySelector('.dialog'),null);assert.equal(document.querySelectorAll('audio').length,1);button('发现音乐').click();await wait(()=>document.body.textContent.includes('合成 QQ 每日曲目'));assert(calls.includes('qq_daily_songs'));assert.equal(button('每日推荐').getAttribute('aria-selected'),'true');assert(!button('为你推荐的歌单'));activateSong(document.querySelector('.song'));await wait(()=>resolveArgs.at(-1)?.mid==='DAILY1');assert.equal(resolveArgs.at(-1).mediaMid,'MEDDAILY1');button('推荐新歌').click();await wait(()=>document.body.textContent.includes('合成 QQ 推荐新歌'));assert(calls.includes('qq_recommended_new_songs'));assert.equal(document.querySelector('.nr-vip-chip')?.textContent,'VIP');button('推荐歌单').click();await wait(()=>button('合成 QQ 推荐歌单'));assert(calls.includes('qq_recommended_playlists'));button('合成 QQ 推荐歌单').click();await wait(()=>document.body.textContent.includes('合成 QQ 曲目'));assert(calls.includes('qq_web_playlist_tracks'));button('退出').click();await wait(()=>button('扫码登录 QQ 音乐'));assert(calls.includes('qq_web_logout'));assert(!calls.some(x=>/netease_logout|report|scrobble/.test(x)));console.log('通过：macOS 合成 QQ 授权状态、原生媒体协议、本机退出与单音频');
}finally{globalThis.setTimeout=originalTimer;dom.window.close();if(resolve(temp).startsWith(resolve(tmpdir(),'qq-login-test-')))await rm(temp,{recursive:true,force:true})}
