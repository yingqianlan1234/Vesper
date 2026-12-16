const activateSong=el=>{const active=document.querySelector('.provider-switch button[aria-pressed="true"]');if(active?.textContent.trim()==='网易云')el.dispatchEvent(new window.MouseEvent('dblclick',{bubbles:true}));else el.click();};
import {JSDOM} from 'jsdom';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const temp=await mkdtemp(join(tmpdir(),'qq-community-test-'));
const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost'});
globalThis.window=dom.window;globalThis.document=dom.window.document;
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
for(const name of ['MutationObserver','HTMLElement','Event'])globalThis[name]=dom.window[name];
const calls=[];let pause=0,play=0;
window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
 calls.push({command,args});
 if(command==='netease_account'||command==='qq_web_account')return {profile:null};
 if(command==='netease_search')return {result:{songs:[{id:'same',name:'网易合成',artists:[{name:'甲'}]}],songCount:1}};
 if(command==='netease_lyric')return {lrc:{lyric:''}};
 if(command==='netease_url')return {data:[{code:200,url:'https://example.invalid/audio'}]};
 if(command==='qq_web_resolve')throw Error('请先登录 QQ 音乐');
 if(command==='qq_web_lyric')throw Error('歌词不可用');
 if(command==='qq_search'){
  const songs=args.page===1?Array.from({length:25},(_,i)=>({
   id:i===0?'same':`MID${i+1}`,name:i===0?'QQ合成':`QQ曲目 ${i+1}`,artists:[{name:'乙'}],album:{name:'丙'},
  })):[];
  return {result:{songs,songCount:null},page:args.page,hasMore:null};
 }
 throw Error('unexpected command');
}};
dom.window.HTMLMediaElement.prototype.play=function(){play++;this.dispatchEvent(new Event('play'));this.dispatchEvent(new Event('playing'));return Promise.resolve()};
dom.window.HTMLMediaElement.prototype.pause=function(){pause++;this.dispatchEvent(new Event('pause'))};
dom.window.HTMLMediaElement.prototype.load=function(){};
const wait=async(fn)=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,10))}throw Error('等待状态超时')};
const button=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t);
const search=async(text)=>{const el=document.querySelector('input[placeholder="搜索歌曲、歌手"]');Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set.call(el,text);el.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>setTimeout(r,10));el.closest('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));};
try{
 const built=await build({configFile:false,logLevel:'error',plugins:[react()],build:{outDir:temp,emptyOutDir:false,rollupOptions:{input:resolve('src/main.jsx')}}});
 await import(pathToFileURL(join(temp,built.output.find(x=>x.type==='chunk'&&x.isEntry).fileName)));
 await wait(()=>button('扫码登录'));await search('网易查询');await wait(()=>document.body.textContent.includes('网易合成'));
 activateSong(document.querySelector('.song'));await wait(()=>document.querySelector('audio').src.includes('audio'));
 const audio=document.querySelector('audio'),src=audio.src,playing=play,paused=pause;
 button('QQ 音乐').click();await wait(()=>document.body.textContent.includes('登录后可查看 QQ 歌单') && document.querySelector('.nr-online-empty .nr-hint-head'));
 assert(document.querySelector('.nr-online-empty .nr-hint-head').textContent.includes('登录后可查看 QQ 歌单'));
 assert.equal(document.querySelector('.nr-online-empty :is(.nr-resume, .lw-card, .empty-intro)'), null);
 assert(button('扫码登录 QQ 音乐'));await search('合成查询');await wait(()=>document.body.textContent.includes('QQ合成'));
 assert(!document.querySelector('.song.selected'));assert.equal(audio.src,src);assert.equal(play,playing);assert.equal(pause,paused);
 activateSong(document.querySelector('.song'));await wait(()=>document.body.textContent.includes('请先登录 QQ 音乐'));assert.equal(audio.src,src);
 const searchRequests=()=>calls.filter(x=>x.command==='qq_search').map(x=>[x.args.page,x.args.pageSize]);
 for(const firstTrack of [6,11,16,21]){
  button('请求下一页').click();
  await wait(()=>document.querySelector('.song')?.textContent.includes(`QQ曲目 ${firstTrack}`));
  assert.equal(document.querySelectorAll('.song').length,5);
 }
 assert.deepEqual(searchRequests(),[[1,25]]);
 button('请求下一页').click();await wait(()=>document.body.textContent.includes('本页没有找到歌曲'));assert(document.body.textContent.includes('没有找到“合成查询”'));
 button('上一页').click();await wait(()=>document.querySelector('.song')?.textContent.includes('QQ曲目 21'));
 await search('合成查询');await wait(()=>document.querySelector('.song')?.textContent.includes('QQ合成'));
 assert.deepEqual(searchRequests(),[[1,25],[2,25]]);
 assert.equal(audio.src,src);assert.equal(play,playing);assert.equal(pause,paused);
 button('网易云').click();await wait(()=>document.body.textContent.includes('网易合成'));assert.equal(audio.src,src);
 console.log('通过：QQ 五页批次缓存、空页、同 ID 来源隔离和切换保留网易音频');
}finally{dom.window.close();if(resolve(temp).startsWith(resolve(tmpdir(),'qq-community-test-')))await rm(temp,{recursive:true,force:true});}
