const activateSong=el=>{const active=document.querySelector('.provider-switch button[aria-pressed="true"]');if(active?.textContent.trim()==='网易云')el.dispatchEvent(new window.MouseEvent('dblclick',{bubbles:true}));else el.click();};
import {JSDOM} from 'jsdom';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

const temp=await mkdtemp(join(tmpdir(),'qq-stream-race-'));
const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost'});
globalThis.window=dom.window;globalThis.document=dom.window.document;
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
for(const name of ['MutationObserver','HTMLElement','Event'])globalThis[name]=dom.window[name];
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
const pendingB=deferred(), pendingC=deferred(), pausedB=deferred(), resumedA=deferred();
let aRequests=0, bRequests=0, cRequests=0, playingStream=null, candidateStream=null, playCount=0, paused=true;
const track=(id,name)=>({id,name,artists:[{name:'合成歌手'}],album:{name:'合成专辑'},duration:120000});
const qqa='http://vespermedia.localhost/SYNTHETICA',qqb='http://vespermedia.localhost/SYNTHETICB',netease='https://example.invalid/synthetic-c';
// Simulate the Rust boundary: resolving a new QQ URL only creates a candidate.
// The candidate becomes the playing stream only when the shared audio selects it.
const srcProperty=Object.getOwnPropertyDescriptor(dom.window.HTMLMediaElement.prototype,'src');
Object.defineProperty(dom.window.HTMLMediaElement.prototype,'src',{...srcProperty,set(value){srcProperty.set.call(this,value);if(value===qqa||value===qqb){assert.equal(value,candidateStream,'只有候选音频可转为正在播放');playingStream=value;}else playingStream=null;}});
Object.defineProperty(dom.window.HTMLMediaElement.prototype,'paused',{get(){return paused;}});
dom.window.HTMLMediaElement.prototype.play=function(){paused=false;playCount++;this.dispatchEvent(new Event('play'));this.dispatchEvent(new Event('playing'));return Promise.resolve()};
dom.window.HTMLMediaElement.prototype.pause=function(){paused=true;this.dispatchEvent(new Event('pause'))};dom.window.HTMLMediaElement.prototype.load=function(){};
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{switch(cmd){
 case 'playback_state_load':return {status:'empty'};
 case 'playback_state_save':return {saved:true};
 case 'netease_account':return {profile:{userId:'200',nickname:'合成网易用户'}};
 case 'netease_playlists':return {playlist:[{id:1,name:'合成网易歌单'}],more:false};
 case 'netease_playlist':return {songs:[track(3,'合成网易 C')],hasMore:false};
 case 'netease_lyric':return {lrc:{lyric:''}};
 case 'netease_url':cRequests++;if(cRequests===1)return pendingC.promise;return {data:[{code:200,url:netease}]};
 case 'qq_web_account':return {profile:{userId:'100',nickname:'合成 QQ 用户'}};
 case 'qq_web_playlists':return {playlist:[{id:'1',name:'合成 QQ 歌单'}],more:null};
 case 'qq_web_playlist_tracks':return {songs:[track('A','合成 QQ A'),track('B','合成 QQ B')],hasMore:false,total:2};
 case 'qq_web_lyric':return {lrc:{lyric:''}};
 case 'qq_web_resolve':
   if(args.mid==='A'){
     if(++aRequests===2) await resumedA.promise;
     candidateStream=qqa;
   } else if(args.mid==='B'){
     await (++bRequests===1?pendingB:pausedB).promise;
     candidateStream=qqb;
   } else throw Error('意外的合成 QQ 曲目');
   return {data:[{code:200,url:candidateStream}]};
 default:throw Error('意外的合成 IPC: '+cmd);
}}};
const wait=async(fn,label)=>{for(let i=0;i<400;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('等待超时：'+label);};
const button=text=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
try{
 const built=await build({configFile:false,logLevel:'error',plugins:[react()],build:{outDir:temp,emptyOutDir:false,rollupOptions:{input:process.env.PRISM_TEST_ENTRY||resolve('src/main.jsx')}}});
 await import(pathToFileURL(join(temp,built.output.find(x=>x.type==='chunk'&&x.isEntry).fileName)));
 await wait(()=>button('合成网易歌单'),'网易初始化');button('QQ 音乐').click();await wait(()=>button('合成 QQ 歌单'),'QQ 歌单');button('合成 QQ 歌单').click();await wait(()=>document.querySelectorAll('.song').length===2,'QQ 曲目');
 activateSong(document.querySelectorAll('.song')[0]);await wait(()=>playingStream===qqa&&playCount===1,'QQ A 播放');const audio=document.querySelector('audio');assert.equal(audio.src,qqa);
 activateSong(document.querySelectorAll('.song')[1]);await wait(()=>bRequests===1,'QQ B 解析在途');button('网易云').click();await wait(()=>button('合成网易歌单'),'网易工作区');button('合成网易歌单').click();await wait(()=>document.querySelectorAll('.song').length===1,'网易 C 曲目');activateSong(document.querySelector('.song'));await wait(()=>cRequests===1,'网易 C 请求在途');
 pendingB.resolve();await wait(()=>candidateStream===qqb,'QQ B 返回候选');await new Promise(r=>setTimeout(r,30));assert.equal(audio.src,qqa,'过期 QQ B 不得覆盖 audio');assert.equal(playingStream,qqa,'QQ B 候选不得替换当前流');assert.equal(playCount,1);
 pendingC.reject(Error('合成 C 请求失败'));await wait(()=>document.body.textContent.includes('合成 C 请求失败'),'网易 C 失败');assert.equal(audio.src,qqa,'网易 C 失败后仍保留 QQ A');assert.equal(playingStream,qqa);
 activateSong(document.querySelector('.song'));await wait(()=>audio.src===netease&&playCount===2,'网易 C 重试成功');assert.equal(playingStream,null,'成功切换后 QQ A 不再是播放器当前流');assert.equal(document.querySelectorAll('audio').length,1);
 button('QQ 音乐').click();await wait(()=>document.querySelectorAll('.song').length===2,'回到 QQ 歌单');
 activateSong(document.querySelectorAll('.song')[1]);await wait(()=>bRequests===2,'QQ B 再次解析');
 const toggle=()=>[...document.querySelectorAll('.play-toggle')].find(b=>!b.disabled);
 await wait(()=>toggle()?.getAttribute('aria-label')==='暂停','暂停按钮可用');toggle().click();
 await wait(()=>audio.paused,'用户暂停');pausedB.resolve();await wait(()=>audio.src===qqb,'QQ B 音源返回');
 assert.equal(audio.paused,true,'迟到的音源不得覆盖暂停意图');assert.equal(playCount,2);
 await wait(()=>toggle()?.getAttribute('aria-label')==='播放','待用户重新播放');toggle().click();
 await wait(()=>!audio.paused&&playCount===3,'按播放恢复 QQ B');
 activateSong(document.querySelectorAll('.song')[0]);await wait(()=>aRequests===2,'再次解析 QQ A');
 await wait(()=>toggle()?.getAttribute('aria-label')==='暂停','切歌中可暂停');toggle().click();
 await wait(()=>audio.paused&&toggle()?.getAttribute('aria-label')==='播放','切歌中已暂停');toggle().click();
 await wait(()=>!audio.paused,'音源返回前已主动恢复');resumedA.resolve();
 await wait(()=>audio.src===qqa&&!audio.paused&&playCount===5,'新音源尊重最后一次播放意图');
 assert.equal(document.querySelectorAll('audio').length,1);
 console.log('通过：过期 QQ 请求隔离，切歌中暂停后可在音源返回前或返回后恢复播放');
}finally{dom.window.close();if(resolve(temp).startsWith(resolve(tmpdir(),'qq-stream-race-')))await rm(temp,{recursive:true,force:true})}
