import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHash} from 'node:crypto';
import {inspect, activate, enabledSources, providerId, sourceProvider, registry} from './source-plugins.js';
import {aggregateSources} from './aggregate-search.js';

// 仅对本文件中的合成代码模拟宿主，社区代码只能交给 Rust QuickJS。
const read = name => readFileSync('src-tauri/source-plugins/src/'+name+'.js','utf8');
function host(script, request) {
  let plugin;
  const vesper = {request, register:p => { plugin = p; }, codec(op, a, b) {
    if (op === 'from') return [...Buffer.from(a,b)];
    if (op === 'string') return Buffer.from(a).toString(b);
    if (op === 'digest') return [...createHash(a).update(Buffer.from(b)).digest()];
    throw Error(op);
  }};
  runInNewContext('('+read('musicfree')+')(function(module,exports,require){\n'+script+'\n},'+
    read('mf-html')+','+read('mf-crypto')+')', {vesper}, {timeout:500});
  return plugin;
}
const script = `
 const song = {title:'蓝',artist:'乐队',id:7,duration:2.25,hash:'x'.repeat(600)};
 module.exports = {platform:'测试台',version:'1.2',author:'作者',
 search:(q,page,type)=>({data:q==='蓝'&&page===1&&type==='music'?[song]:[]}),
 getMediaSource:(item,q)=>({url:'https://example.org/'+item.hash.length+'/'+q}),
 getLyric:item=>({rawLrc:'[00:00]'+item.title}),
 getTopLists:()=>[{data:[{id:9,title:'热榜'}]}],
 getTopListDetail:item=>({musicList:item.id===9?[song]:[]}),
 getAlbumInfo:()=>({musicList:[song]}),getMusicSheetInfo:()=>({musicList:[song]}),
 importMusicSheet:url=>url==='link'?[song]:[]
 }`;
const local = await inspect(Buffer.from(script));
const run = async (p,m,input) => {
  const api = host(p.script);
  return m==='musicfree' ? api.metadata : JSON.parse(JSON.stringify(await api[m](input)));
};
test('本地、市场摘要和确认后身份校验，进入平台与聚合搜索',async()=>{
  const active = await activate(local, run);
  const entry = {...active.metadata,sha256:local.sha256,url:'https://example.org/a',description:'测试'};
  registry([entry]);
  assert.equal((await activate(await inspect(Buffer.from(script),entry),run)).metadata.name,'测试台');
  await assert.rejects(inspect(Buffer.from(script+' '),entry),/SHA-256/);
  const relabeled = await activate(await inspect(Buffer.from(script),{...entry,name:'冒名',version:'9.9'}),run);
  assert.equal(relabeled.metadata.name,'测试台');
  assert.equal(relabeled.metadata.version,'1.2');
  assert.equal(enabledSources([active]).length,1);
  assert.equal(aggregateSources([active],{[providerId(active)]:{search:true}})[0].name,'测试台');
});
test('坏格式、缺字段与未知模块拒绝激活',async()=>{
  await assert.rejects(inspect(Buffer.from('invalid')));
  for (const s of ['module.exports={',script.replace('author:', 'unknown:'),script.replace('getMediaSource','x'),"require('fs');"+script])
    await assert.rejects(activate(await inspect(Buffer.from(s)),run));
});
test('跨调用保留曲目、毫秒、榜单与详情',async()=>{
  const p = sourceProvider(local,run,x=>x);
  const [song] = (await p.search('蓝')).result.songs;
  assert.equal(song.duration,2250);
  assert.equal(await p.resolvePlayback(song.id),'https://example.org/600/standard');
  assert.equal(await p.getLyrics(song.id),'[00:00]蓝');
  const [top] = await p.getPlaylists();
  for (const id of [top.id,'["album",{}]','["sheet",{}]','["import","link"]'])
    assert.deepEqual((await p.getPlaylistTracks(id)).songs,[song]);
});
test('缺少可选接口降级，异常和超时交给现有错误处理',async()=>{
  const api=host(script.replace('getLyric','other'));
  assert.equal(await api.lyrics({id:'{}'}),'');
  assert.equal((await api.playlist({id:'["artist",{}]'})).length,0);
  await assert.rejects(host(script.replace("search:(q,page,type)=>", "search:()=>{throw Error('失败')},unused:()=>")).search({}),/失败/);
  assert.throws(()=>host('while(true){}'),/timed out/);
});
test('axios 只调用 vesper.request，参数与响应、HTML 选择器和摘要',async()=>{
  const api=host(`
    const axios=require('axios').default, $=require('cheerio').load('<ul><li class="a"><b id="b" x="v">A&amp;B</b></li></ul>');
    const b=$('ul > li.a').first().find('#b[x]');
    if(b.text()!=='A&B'||b.attr('x')!=='v'||b.parent().html()!=='<b id="b" x="v">A&amp;B</b>') throw Error('html');
    if(require('crypto-js').MD5('abc').toString()!=='900150983cd24fb0d6963f7d28e17f72') throw Error('md5');
    module.exports={platform:'p',author:'a',version:'1',getMediaSource(){},
    async search(){const r=await axios.post('https://example.org',{v:1},{params:{q:'曲'},headers:{Accept:'text/plain'},responseType:'text'});
    if(r.data!=='123')throw Error('text');return []}}`, async(url,options)=>{
    assert.equal(url,'https://example.org?q=%E6%9B%B2');
    assert.equal(options.method,'POST');assert.equal(options.body.v,1);assert.equal(options.headers.Accept,'text/plain');
    return {statusCode:200,body:123,rawBody:'123'};
  });
  await api.search({});
});
