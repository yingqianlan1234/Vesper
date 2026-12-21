import test from 'node:test';import assert from 'node:assert/strict';
import {parseLrc,parseYrc,mergeTranslation,mergeRomaji,plainLyricText,parseSongLyrics} from './lyrics.js';import {manualIndex,nextIndex,makePlaybackState,queueMode} from './playback-state.js';import {installMediaSession,updateMediaSession} from './media-session.js';import {createLyricIndexStore} from './lyric-store.js';import {loadSearchHistory,clearSearchHistory,loadNeteaseQuality,loadQqQuality,saveQqQuality} from './utils/format.js';
test('歌词解析多时间戳、排序及忽略无时间标记',()=>{assert.deepEqual(parseLrc('[00:03.50][00:01.00]合成\n[ar:xxx]\n[00:02]另句'),[{at:1,text:'合成'},{at:2,text:'另句'},{at:3.5,text:'合成'}]);assert.deepEqual(parseLrc(''),[])});
test('列表循环、顺序和随机不立即重复',()=>{assert.equal(queueMode('repeat-one',{type:'fm'}),'sequential');assert.equal(queueMode('shuffle',{source:'fm'}),'sequential');assert.equal(nextIndex('list-loop',2,3),0);assert.equal(nextIndex('sequential',2,3),0);assert.equal(nextIndex('repeat-one',2,3),2);assert.notEqual(nextIndex('shuffle',1,3,()=>0),1);assert.equal(manualIndex('list-loop',0,3,-1),2);assert.notEqual(manualIndex('shuffle',1,3,-1,()=>0),1);assert.equal(makePlaybackState({accountId:'1',mode:'list-loop',volume:1}).mode,'list-loop')});
test('媒体会话状态和媒体键绑定均可降级',()=>{const handlers={};const session={setActionHandler:(a,f)=>handlers[a]=f};let n=0;const release=installMediaSession(session,{play:()=>n++});handlers.play();assert.equal(n,1);class Metadata{constructor(x){Object.assign(this,x)}}updateMediaSession(session,Metadata,{name:'合成',artists:[{name:'歌手'}]},true);assert.equal(session.playbackState,'playing');assert.equal(session.metadata.title,'合成');updateMediaSession(session,Metadata,{name:'合成',album:{name:'专辑'},al:{picUrl:'http://p1.music.126.net/test.jpg'}},true);assert.equal(session.metadata.artwork[0].src,'https://p1.music.126.net/test.jpg');updateMediaSession(session,Metadata,null,false);assert.equal(session.playbackState,'none');release();assert.equal(handlers.play,null);assert.doesNotThrow(()=>installMediaSession(null,{}));});

test('翻译歌词只合并相近时间的行',()=>{const source=parseLrc('[00:01.00]甲\n[00:04.00]乙');const translated=parseLrc('[00:01.10]翻译甲\n[00:07.00]不匹配');const out=mergeTranslation(source,translated);assert.equal(out[0].translation,'翻译甲');assert.equal(out[1].translation,undefined);assert.deepEqual(source[0],{at:1,text:'甲'});});
test('罗马音歌词只合并相近时间的行且不覆盖译文',()=>{const source=mergeTranslation(parseLrc('[00:01.00]夜车\n[00:05.00]街灯'),parseLrc('[00:01.05]Night Bus'));const out=mergeRomaji(source,parseLrc('[00:01.08]ye che\n[00:09.00]skip'));assert.equal(out[0].translation,'Night Bus');assert.equal(out[0].romaji,'ye che');assert.equal(out[1].romaji,undefined);});
test('逐字歌词（QQ QRC）同样合并译文与罗马音，无伴随歌词时原样返回',()=>{const timed=[{at:1,text:'原文甲',words:[{text:'原文甲',start:1,end:2}]},{at:5,text:'原文乙'}];const out=parseSongLyrics({timedLines:timed,tlyric:{lyric:'[00:01.05]译文甲\n[00:09.00]不匹配'},romalrc:{lyric:'[00:01.08]luo ma jia'}});assert.equal(out[0].translation,'译文甲');assert.equal(out[0].romaji,'luo ma jia');assert.equal(out[0].words,timed[0].words);assert.equal(out[1].translation,undefined);assert.equal(parseSongLyrics({timedLines:timed}),timed);});
test('LRC 支持 offset 偏移与冒号毫秒格式',()=>{assert.deepEqual(parseLrc('[offset:500]\n[00:02:50]甲行\n[00:05.125]乙行'),[{at:2,text:'甲行'},{at:4.625,text:'乙行'}]);assert.deepEqual(parseLrc('[offset:-200]\n[00:00.00]开头'),[{at:0.2,text:'开头'}]);});
test('lyric-store 幂等写入、精准通知与退订隔离',()=>{const a=createLyricIndexStore(-1);const b=createLyricIndexStore(-1);const seen=[];const unsub=a.subscribe(v=>seen.push(v));assert.equal(a.getSnapshot(),-1);assert.equal(a.setIndex(-1),false);assert.equal(a.setIndex(2),true);assert.equal(a.setIndex(2),false);assert.equal(b.getSnapshot(),-1);assert.deepEqual(seen,[2]);unsub();assert.equal(a.setIndex(4),true);assert.deepEqual(seen,[2]);});
test('localStorage 旧键 prism.* 自动迁移到 vesper.* 并清理旧键',()=>{const prevDescriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');const store=new Map([['prism.searchHistory.netease',JSON.stringify(['夜车','山阴路'])],['prism.netease.quality','lossless']]);Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}});try{assert.deepEqual(loadSearchHistory('netease'),['夜车','山阴路']);assert.equal(store.get('vesper.searchHistory.netease'),JSON.stringify(['夜车','山阴路']));assert.equal(store.has('prism.searchHistory.netease'),false);assert.equal(loadNeteaseQuality(),'lossless');assert.equal(store.get('vesper.netease.quality'),'lossless');assert.equal(store.has('prism.netease.quality'),false);assert.equal(loadQqQuality(),'standard');assert.equal(saveQqQuality('lossless'),'lossless');assert.equal(store.get('vesper.qqmusic.quality'),'lossless');assert.equal(loadQqQuality(),'lossless');assert.equal(saveQqQuality('hires'),'standard');assert.equal(store.get('vesper.qqmusic.quality'),'standard');clearSearchHistory('netease');assert.equal(store.has('vesper.searchHistory.netease'),false);}finally{if(prevDescriptor)Object.defineProperty(globalThis,'localStorage',prevDescriptor);else delete globalThis.localStorage;}});

test('增强 LRC 保留停顿、空格及逐字时间，并统一应用 offset', () => {
  const [line] = parseLrc('[offset:100]\n[00:01.10]<00:01.50>唱<00:02.00> here<00:03.00>');
  assert.equal(line.text, '唱 here');
  assert.equal(line.at, 1);
  assert.deepEqual(line.words, [
    { text: '唱', start: 1.4, end: 1.9 },
    { text: ' here', start: 1.9, end: 2.9 },
  ]);
});

test('网易逐字歌词按绝对起点和独立时长推进，保留字间休止', () => {
  const [line] = parseYrc('{"t":0,"c":[]}\n[1000,3000](1200,250,0)慢(2100,900,0)慢来');
  assert.equal(line.text, '慢慢来');
  assert.deepEqual(line.words, [
    { text: '慢', start: 1.2, end: 1.45 },
    { text: '慢来', start: 2.1, end: 3 },
  ]);
  assert.deepEqual(parseYrc('[1000,4000]无逐字数据'), []);
});

test('复用副歌的增强 LRC 将逐字时间移到第二次演唱的位置', () => {
  const [, repeat] = parseLrc('[00:01][00:11]<00:01>又<00:02>见<00:03>');
  assert.deepEqual(repeat.words.map(({ start, end }) => [start, end]), [[11, 12], [12, 13]]);
});

test('歌词复制保留副歌和字间空格，不带时间标签；译文按需交错', () => {
  const original = parseLrc('[00:01][00:11]<00:01>Wind<00:02> and rain<00:03>\n[00:05]灯还亮着');
  const translated = mergeTranslation(original, parseLrc('[00:01.05]风与雨\n[00:09]不匹配'));
  assert.equal(plainLyricText(translated), 'Wind and rain\n灯还亮着\nWind and rain');
  assert.equal(plainLyricText(translated, { withTranslation: true }), 'Wind and rain\n风与雨\n灯还亮着\nWind and rain');
  assert.equal(plainLyricText(parseYrc('[1000,3000](1200,250,0)慢(2100,900,0)慢来')), '慢慢来');
});

test('歌词复制对无歌词、纯空白、重复译文和换行的处理', () => {
  assert.equal(plainLyricText([]), '');
  assert.equal(plainLyricText([
    { text: ' ' },
    { text: '同一句', translation: '同一句' },
    { text: 'Stay\r\nhere', translation: ' ' },
  ], { withTranslation: true }), '同一句\nStay\nhere');
});
