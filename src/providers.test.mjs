import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {qqLocalHandle} from './utils/format.js';

const calls=[];
globalThis.window={__TAURI_INTERNALS__:{invoke:async(command,args)=>{
 calls.push({command,args});
 if(command==='qq_web_lyric')return {lrc:{lyric:'[00:00]合成'}};
 if(command==='qq_search')return {result:{songs:[],songCount:null},page:args.page,hasMore:null};
 return {command,args};
}}};
const {getProvider,capabilities,capabilitiesForHost,recommendationCapabilities,desktop}=await import('./providers.js');

test('macOS 支持三源和应用内更新，Windows 专属能力由宿主控制',()=>{
 const mac=capabilitiesForHost({qqMusic:true,globalShortcuts:false,desktopLyric:true,closeBehavior:false,appUpdater:true,customTitlebar:true,autostart:false,customPlaylistsStorage:true,localTrackCover:true,feedback:false});
 assert.deepEqual(mac.local,{...capabilities.local,getCover:true});
 assert.equal(mac.netease,capabilities.netease);
 assert.equal(mac.qqmusic.available,true);
 assert.deepEqual(mac.desktop,{globalShortcuts:false,desktopLyric:true,closeBehavior:false,playbackWatch:false,appUpdater:true,customTitlebar:true,autostart:false,customPlaylistsStorage:true,feedback:false});
 const windows=capabilitiesForHost({qqMusic:true,globalShortcuts:true,desktopLyric:true,closeBehavior:true,playbackWatch:true,appUpdater:true,customTitlebar:true,autostart:true,customPlaylistsStorage:true,localTrackCover:true,feedback:true});
 assert.equal(windows.qqmusic.available,true);
 assert.deepEqual(windows.desktop,{globalShortcuts:true,desktopLyric:true,closeBehavior:true,playbackWatch:true,appUpdater:true,customTitlebar:true,autostart:true,customPlaylistsStorage:true,feedback:true});
 assert.equal(capabilitiesForHost(undefined),capabilities);
 assert.equal(capabilitiesForHost({qqMusic:true,neteaseListeningReport:true}).netease.reportListening,true);
 assert.equal(capabilitiesForHost({qqMusic:true}).netease.reportListening,false);
});

test('QQ 播放回滚只接受 Windows 和 macOS 的本地媒体句柄',()=>{
 const handle='a'.repeat(40);
 assert.equal(qqLocalHandle(`http://vespermedia.localhost/${handle}`),handle);
 assert.equal(qqLocalHandle(`vespermedia://localhost/${handle}`),handle);
 for(const url of [`vespermedia://example.com/${handle}`,`vespermedia://localhost/${handle}?token=x`,`http://vespermedia.localhost:8000/${handle}`]){
  assert.equal(qqLocalHandle(url),null);
 }
});

test('本地曲库由独立 provider 注入，IPC 参数只包含曲库标识和状态', async () => {
 const local=await getProvider('local');
 assert.equal(local.capabilities,capabilities.local);
 assert.deepEqual(capabilities.local,{manageFolders:true,scanLibrary:true,getTracks:true,resolvePlayback:true,getLyrics:true,persistQueue:true,getCover:false});
 const queue={ids:['a'.repeat(64)],index:0,position:3};
 for(const [method,params,command,args] of [
  ['getFolders',[],'local_library_folders_get',{}],
  ['pickFolder',[],'local_library_folder_pick',{}],
  ['removeFolder',['folder'],'local_library_folder_remove',{id:'folder'}],
  ['scan',[],'local_library_scan',{}],
  ['getTracks',[{offset:200,limit:20}],'local_library_tracks_get',{offset:200,limit:20}],
  ['resolvePlayback',['track'],'local_track_resolve',{id:'track'}],
  ['getLyrics',['track'],'local_track_lyric',{id:'track'}],
  ['getCover',['track'],'local_track_cover',{id:'track'}],
  ['getQueue',[],'local_queue_get',{}],
  ['setQueue',[queue],'local_queue_set',{queue}]
 ]){
  await local[method](...params);
  assert.deepEqual(calls.at(-1),{command,args});
 }
});
const features=['login','logout','restoreSession','getUserProfile','search','getPlaylists','getPlaylistTracks','getLyrics','resolvePlayback','getRecommendations','reportListening'];
const libraryFeatures=['searchPagination','searchCategories','likeTrack','getLikedSongIds','trashFmTrack','editPlaylistTracks'];

test('两平台独立声明基础能力和网易增强能力；未知平台明确拒绝',async()=>{
 for(const id of ['netease','qqmusic']){
  const provider=await getProvider(id);
  assert.deepEqual(Object.keys(provider.capabilities).sort(),[...features,'playbackQuality',...libraryFeatures].sort());
  assert.equal(provider.capabilities,capabilities[id]);
  assert.equal(provider.recommendationCapabilities,recommendationCapabilities[id]);
  assert(Object.isFrozen(provider.recommendationCapabilities));
  assert.equal(provider.capabilities.playbackQuality,true);
  for(const feature of features){assert.equal(typeof provider.capabilities[feature],'boolean');assert.equal(typeof provider[feature],'function');}
  for(const feature of libraryFeatures)assert.equal(provider.capabilities[feature],id==='netease');
 }
 assert.notEqual(capabilities.netease,capabilities.qqmusic);
 await assert.rejects(getProvider('missing'),e=>e.code==='unsupported'&&!!e.message);
});

test('网易 P1 使用固定 IPC 命令和 camelCase 参数，保留旧播放调用',async()=>{
 const provider=await getProvider('netease');
 await provider.search('合成查询',{offset:40,searchType:1000});
 assert.deepEqual(calls.at(-1),{command:'netease_search',args:{query:'合成查询',offset:40,searchType:1000}});
 await provider.resolvePlayback(1,{level:'lossless'});
 assert.deepEqual(calls.at(-1),{command:'netease_url',args:{id:1,level:'lossless'}});
 await provider.resolvePlayback(1,null);
 assert.deepEqual(calls.at(-1),{command:'netease_url',args:{id:1}});
 for(const [method,params,command,args] of [
  ['likeTrack',[1,false],'netease_like',{id:1,like:false}],
  ['getLikedSongIds',[],'netease_likelist',{}],
  ['trashFmTrack',[1],'netease_fm_trash',{id:1}],
  ['editPlaylistTracks',['del',2,1],'netease_playlist_tracks_op',{op:'del',pid:2,trackId:1}],
  ['editPlaylistTracks',['add',2,[1,3]],'netease_playlist_tracks_op',{op:'add',pid:2,trackIds:[1,3]}]
 ]){
  await provider[method](...params);
  assert.deepEqual(calls.at(-1),{command,args});
 }
});

test('网易能力仍映射原受控 IPC，二维码扩展保留',async()=>{
 const provider=await getProvider('netease');
 const expected=[['login','netease_qr_start'],['logout','netease_logout'],['restoreSession','netease_account'],['getUserProfile','netease_account'],['search','netease_search','同名',{query:'同名'}],['getPlaylists','netease_playlists'],['getPlaylistTracks','netease_playlist',1,{id:1}],['getLyrics','netease_lyric',1,{id:1}],['resolvePlayback','netease_url',1,{id:1}],['qrStart','netease_qr_start'],['qrCheck','netease_qr_check'],['qrCancel','netease_qr_cancel']];
 for(const [method,command,arg,args] of expected){await provider[method](arg);assert.deepEqual(calls.at(-1),{command,args:args||{}});}
 assert.equal(provider.capabilities.getRecommendations,true);
 assert.deepEqual(provider.recommendationCapabilities,{daily:true,resources:true,playlists:true,fm:true,newsong:true});
 for(const [kind,command] of [['daily','netease_daily_songs'],['resources','netease_recommended_resources'],['playlists','netease_personalized_playlists'],['newsong','netease_recommended_new_songs'],['fm','netease_private_fm']]){await provider.getRecommendations(kind);assert.deepEqual(calls.at(-1),{command,args:{}});}
 const before=calls.length;for(const kind of ['unknown','constructor',undefined])await assert.rejects(provider.getRecommendations(kind),e=>e.code==='unsupported');assert.equal(calls.length,before);
 await provider.setListeningReportEnabled({accountId:'1',enabled:true});
 assert.deepEqual(calls.at(-1),{command:'netease_listening_set',args:{accountId:'1',enabled:true}});
 const report={action:'play',accountId:'1',permit:'a'.repeat(32),seconds:35,ended:true};
 await provider.reportListening({...report,cookie:'not forwarded',url:'not forwarded'});
 assert.deepEqual(calls.at(-1),{command:'netease_listening_report',args:report});
});

test('QQ 实际 mock 所有能力均不访问网络、IPC、Worker 或浏览器凭据存储',async()=>{
 const attempts=[];
 const forbidden=name=>function(){attempts.push(name);throw Error('禁止副作用：'+name);};
 const saved=new Map();
 for(const name of ['fetch','WebSocket','Worker','SharedWorker','XMLHttpRequest','EventSource']){
  saved.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
  Object.defineProperty(globalThis,name,{configurable:true,writable:true,value:forbidden(name)});
  window[name]=globalThis[name];
 }
 const before=calls.length;
 window.localStorage={getItem:forbidden('localStorage.getItem'),setItem:forbidden('localStorage.setItem')};
 window.sessionStorage={getItem:forbidden('sessionStorage.getItem'),setItem:forbidden('sessionStorage.setItem')};
 const invoke=window.__TAURI_INTERNALS__.invoke;
 window.__TAURI_INTERNALS__.invoke=forbidden('IPC');
 try{
  const {qq}=await import('./qq-mock.js');
  assert.equal((await qq.restoreSession()).profile,null);
  assert.equal((await qq.getUserProfile()).profile,null);
  await assert.rejects(qq.getPlaylists(),e=>e.code==='auth'||/登录/.test(e.message));
  const login=await qq.login();assert.equal(login.profile.userId,'qq-mock-account');
  assert.equal((await qq.getUserProfile()).profile.userId,login.profile.userId);
  const lists=await qq.getPlaylists();assert(lists.playlist.length>0);
  const tracks=await qq.getPlaylistTracks(lists.playlist[0].id);assert(tracks.songs.length>0);
  const result=await qq.search(tracks.songs[0].name);assert.equal(result.result.songs[0].id,tracks.songs[0].id);
  await assert.rejects(qq.search('微光',{fail:true}),/模拟搜索失败/);
  assert.deepEqual(qq.recommendationCapabilities,{daily:false,resources:false,playlists:false,fm:false,newsong:false});
  for(const kind of ['daily','resources','playlists','fm','newsong'])await assert.rejects(qq.getRecommendations(kind),e=>e.code==='unsupported');
  for(const name of ['getLyrics','resolvePlayback','getRecommendations','reportListening']){
   assert.equal(qq.capabilities[name],false);
   await assert.rejects(qq[name](tracks.songs[0].id),e=>e.code==='unsupported'&&!!e.message);
  }
  await assert.rejects(qq.getPlaylistTracks('不存在'),/模拟歌单不存在/);
  assert.equal((await qq.logout()).localCleared,true);
  assert.equal((await qq.restoreSession()).profile,null);
  await assert.rejects(qq.getPlaylists(),e=>e.code==='auth'||/登录/.test(e.message));
  assert.equal(calls.length,before);assert.deepEqual(attempts,[]);
 }finally{
  window.__TAURI_INTERNALS__.invoke=invoke;
  for(const [name,descriptor] of saved)descriptor?Object.defineProperty(globalThis,name,descriptor):delete globalThis[name];
 }
});

test('Release 构建配置使用静态前端且未配置 Node 后台服务（静态检查）',async()=>{
 const config=JSON.parse(await readFile('src-tauri/tauri.conf.json','utf8'));
 const pkg=JSON.parse(await readFile('package.json','utf8'));
 assert.equal(config.productName,'Vesper');assert.equal(config.mainBinaryName,'Vesper');assert.equal(config.identifier,'app.vesper.music');
 assert.equal(config.build.frontendDist,'../dist');
 assert.equal(config.build.beforeBuildCommand,'npm run build');
 assert.equal(config.bundle.externalBin,undefined);
 assert(!Object.keys(pkg.dependencies).some(x=>/netease|concurrently|express/.test(x)));
 const rust=await readFile('src-tauri/src/main.rs','utf8');
 assert(rust.includes('keyring::Entry::new("app.vesper.music", "netease-session")'));
 assert(!/Command::new\s*\(\s*"(?:node|npm|npx)|\.sidecar\s*\(/.test(rust));
});

test('生产 IPC 只注册受限网页登录原型，不注册旧二维码登录',async()=>{
 const rust=await readFile('src-tauri/src/main.rs','utf8');
 const handlers=rust.match(/tauri::generate_handler!\[(.*?)\]\)/s)?.[1];
 assert(handlers);assert(!handlers.includes('qq_login::'));assert(handlers.includes('qq_search'));assert(handlers.includes('qq_web_auth::qq_web_login_open'));assert(handlers.includes('qq_recommended_playlists'));assert(handlers.includes('qq_recommended_new_songs'));assert(handlers.includes('qq_web_auth::qq_daily_songs'));assert(handlers.includes('qq_web_auth::qq_private_fm'));
});

test('QQ 社区适配器映射固定 IPC 参数',async()=>{
 const qq=await getProvider('qqmusic');
 await qq.search('默认页');assert.deepEqual(calls.at(-1),{command:'qq_search',args:{query:'默认页',page:1,pageSize:25}});
 await qq.search('合成查询',{page:2,pageSize:5});
 assert.deepEqual(calls.at(-1),{command:'qq_search',args:{query:'合成查询',page:1,pageSize:25}});
 for(const [name,command] of [['login','qq_web_login_open'],['loginComplete','qq_web_login_complete'],['loginCancel','qq_web_login_cancel'],['logout','qq_web_logout'],['getUserProfile','qq_web_account'],['restoreSession','qq_web_account']]){await qq[name]();assert.equal(calls.at(-1).command,command);}
 await qq.getPlaylists({page:2});assert.deepEqual(calls.at(-1),{command:'qq_web_playlists',args:{page:2}});await qq.getPlaylistTracks('123',{page:3});assert.deepEqual(calls.at(-1),{command:'qq_web_playlist_tracks',args:{id:'123',page:3}});await qq.getLyrics('MID1');assert.deepEqual(calls.at(-1),{command:'qq_web_lyric',args:{mid:'MID1',wordTimed:true}});await qq.resolvePlayback('MID1','MEDIA1');assert.deepEqual(calls.at(-1),{command:'qq_web_resolve',args:{mid:'MID1',mediaMid:'MEDIA1'}});await qq.resolvePlayback('MID1','MEDIA1',{level:'lossless'});assert.deepEqual(calls.at(-1),{command:'qq_web_resolve',args:{mid:'MID1',mediaMid:'MEDIA1',level:'lossless'}});
 await qq.getRecommendations('playlists');assert.deepEqual(calls.at(-1),{command:'qq_recommended_playlists',args:{}});
 await qq.getRecommendations('newsong');assert.deepEqual(calls.at(-1),{command:'qq_recommended_new_songs',args:{}});
 await qq.getRecommendations('daily');assert.deepEqual(calls.at(-1),{command:'qq_daily_songs',args:{}});
 await qq.getPrivateFm();assert.deepEqual(calls.at(-1),{command:'qq_private_fm',args:{firstPlay:true}});
 await qq.getPrivateFm({firstPlay:false});assert.deepEqual(calls.at(-1),{command:'qq_private_fm',args:{firstPlay:false}});
 const before=calls.length;
 for(const kind of ['resources','fm','unknown','constructor',undefined])await assert.rejects(qq.getRecommendations(kind),e=>e.code==='unsupported');
 assert.equal(calls.length,before);
 await assert.rejects(qq.reportListening(),e=>e.code==='unsupported');
});

test('QQ 搜索共享同批请求并缓存成功结果，过期或失败后重新请求',async t=>{
 const qq=await getProvider('qqmusic');
 const internals=window.__TAURI_INTERNALS__;
 t.mock.method(internals,'invoke',async(command,args)=>{
  requests.push({command,args});
  if(fail)throw Error('网络中断');
  const start=(args.page-1)*args.pageSize;
  return {result:{songs:Array.from({length:args.pageSize},(_,index)=>({id:start+index+1}))}};
 });
 const requests=[];
 let now=1_000,fail=false;
 t.mock.method(Date,'now',()=>now);
 const getPage=page=>qq.search('批次缓存查询',{page});
 const returnedIds=response=>response.result.songs.map(song=>song.id);
 const [first,fifth]=await Promise.all([getPage(1),getPage(5)]);
 assert.deepEqual(returnedIds(first),[1,2,3,4,5]);
 assert.deepEqual(returnedIds(fifth),[21,22,23,24,25]);
 assert.equal(fifth.page,5);
 assert.deepEqual(returnedIds(await getPage(6)),[26,27,28,29,30]);
 await getPage(2);
 assert.deepEqual(requests.map(({args})=>[args.page,args.pageSize]),[[1,25],[2,25]]);
 now+=5*60*1_000;
 fail=true;
 await assert.rejects(getPage(1),/网络中断/);
 fail=false;
 assert.deepEqual(returnedIds(await getPage(1)),[1,2,3,4,5]);
 assert.deepEqual(requests.map(({args})=>[args.page,args.pageSize]),[[1,25],[2,25],[1,25],[1,25]]);
});

test('QQ 搜索批量异常时自动回退单页，单页同样失败时抛出异常',async t=>{
 const qq=await getProvider('qqmusic');
 const internals=window.__TAURI_INTERNALS__;
 const requests=[];
 let failSingle=false;
 t.mock.method(internals,'invoke',async(command,args)=>{
  requests.push({command,args});
  if(args.pageSize===25){
   const err=Error('QQ 社区搜索返回数据异常');
   err.code='invalid-response';
   throw err;
  }
  if(failSingle){
   const err=Error('QQ 社区搜索返回数据异常');
   err.code='invalid-response';
   throw err;
  }
  return {result:{songs:[{id:'FALLBACK_1'},{id:'FALLBACK_2'}]},page:args.page};
 });
 const recovered=await qq.search('容错回退测试',{page:1});
 assert.deepEqual(recovered.result.songs.map(song=>song.id),['FALLBACK_1','FALLBACK_2']);
 assert.equal(recovered.page,1);
 assert.deepEqual(requests.map(({args})=>[args.page,args.pageSize]),[[1,25],[1,5]]);
 failSingle=true;
 await assert.rejects(qq.search('容错回退测试',{page:2}),e=>e.code==='invalid-response');
 assert.deepEqual(requests.slice(-2).map(({args})=>[args.page,args.pageSize]),[[1,25],[2,5]]);
});

test('QQ Mock 与社区适配器分别声明真实能力',async()=>{
 const {qq:mock}=await import('./qq-mock.js');
 const community=await getProvider('qqmusic');
 assert.notEqual(mock.capabilities,community.capabilities);
 assert(Object.isFrozen(mock.capabilities));
 for(const name of ['login','logout','getUserProfile','restoreSession','getPlaylists','getPlaylistTracks','search']){assert.equal(mock.capabilities[name],true);assert.equal(community.capabilities[name],true);}
 for(const name of ['getLyrics','resolvePlayback','getRecommendations']){assert.equal(mock.capabilities[name],false);assert.equal(community.capabilities[name],true);await assert.rejects(mock[name](),e=>e.code==='unsupported');}
 assert.equal(mock.capabilities.reportListening,false);assert.equal(community.capabilities.reportListening,false);await assert.rejects(mock.reportListening(),e=>e.code==='unsupported');await assert.rejects(community.reportListening(),e=>e.code==='unsupported');
 assert.deepEqual(mock.recommendationCapabilities,{daily:false,resources:false,playlists:false,fm:false,newsong:false});
 await assert.rejects(mock.getPrivateFm(),e=>e.code==='unsupported');
 assert.deepEqual(community.recommendationCapabilities,{daily:true,resources:false,playlists:true,fm:true,newsong:true});
});

test('桌面功能能力位、事件名与 P2-A IPC 命令参数映射正确',async()=>{
 assert.deepEqual(capabilities.desktop,{globalShortcuts:true,desktopLyric:true,appUpdater:true,autostart:false,customPlaylistsStorage:false,feedback:false});
 assert(Object.isFrozen(capabilities.desktop));
 assert.equal(desktop.capabilities,capabilities.desktop);
 assert.deepEqual(desktop.events,{globalShortcut:'vesper:global-shortcut',desktopLyricState:'vesper:desktop-lyric-state',updateProgress:'vesper:app-update-progress'});
 assert(Object.isFrozen(desktop.events));
 await desktop.globalShortcutsGet();
 assert.deepEqual(calls.at(-1),{command:'global_shortcuts_get',args:{}});
 const bindings={togglePlayback:'Ctrl+Shift+F5',prevTrack:'Ctrl+Alt+F6'};
 await desktop.globalShortcutsSet({enabled:true,bindings});
 assert.deepEqual(calls.at(-1),{command:'global_shortcuts_set',args:{enabled:true,bindings}});
 await desktop.desktopLyricGet();
 assert.deepEqual(calls.at(-1),{command:'desktop_lyric_get',args:{}});
 await desktop.desktopLyricSet({enabled:true});
 assert.deepEqual(calls.at(-1),{command:'desktop_lyric_set',args:{enabled:true}});
 await desktop.desktopLyricSet({enabled:true,locked:true});
 assert.deepEqual(calls.at(-1),{command:'desktop_lyric_set',args:{enabled:true,locked:true}});
 await desktop.desktopLyricUpdate({text:'第一行',translation:'line 1',romaji:'dai ichi',title:'夜车 - 曾轶可',playing:true});
 assert.deepEqual(calls.at(-1),{command:'desktop_lyric_update',args:{text:'第一行',translation:'line 1',romaji:'dai ichi',title:'夜车 - 曾轶可',playing:true}});
 const lyricStyle={layout:'single',theme:'contrast',fontSize:34,karaoke:false};
 await desktop.desktopLyricSet({enabled:true,style:lyricStyle});
 assert.deepEqual(calls.at(-1),{command:'desktop_lyric_set',args:{enabled:true,style:lyricStyle}});
 await desktop.desktopLyricUpdate({text:'第一行',translation:'line 1',romaji:'dai ichi',title:'夜车 - 曾轶可',playing:true,nextText:'第二行',elapsedMs:1200,durationMs:4000,rate:1.25,accentColor:'#F2A65A'});
 assert.deepEqual(calls.at(-1),{command:'desktop_lyric_update',args:{text:'第一行',translation:'line 1',romaji:'dai ichi',title:'夜车 - 曾轶可',playing:true,nextText:'第二行',elapsedMs:1200,durationMs:4000,rate:1.25,accentColor:'#F2A65A'}});
 await desktop.updaterConfigGet();
 assert.deepEqual(calls.at(-1),{command:'app_update_config_get',args:{}});
 await desktop.updaterConfigSet({source:'mirror',channel:'beta',customMirror:'https://mirror.example.com/'});
 assert.deepEqual(calls.at(-1),{command:'app_update_config_set',args:{source:'mirror',channel:'beta',customMirror:'https://mirror.example.com/'}});
 await desktop.updaterChannelVersions({sourceOverride:'mirror'});
 assert.deepEqual(calls.at(-1),{command:'app_update_channel_versions',args:{sourceOverride:'mirror'}});
 await desktop.updaterCheck({sourceOverride:'mirror',channelOverride:'beta'});
 assert.deepEqual(calls.at(-1),{command:'app_update_check',args:{sourceOverride:'mirror',channelOverride:'beta'}});
 await desktop.updaterDownload();
 assert.deepEqual(calls.at(-1),{command:'app_update_download',args:{}});
 await desktop.updaterInstall();
 assert.deepEqual(calls.at(-1),{command:'app_update_install',args:{}});
 await desktop.customPlaylistsLoad();
 assert.deepEqual(calls.at(-1),{command:'custom_playlists_load',args:{}});
 await desktop.customPlaylistsSave({version:1,playlists:[]});
 assert.deepEqual(calls.at(-1),{command:'custom_playlists_save',args:{data:{version:1,playlists:[]}}});
 await desktop.autostartGet();
 assert.deepEqual(calls.at(-1),{command:'autostart_get',args:{}});
 await desktop.autostartSet(true);
 assert.deepEqual(calls.at(-1),{command:'autostart_set',args:{enabled:true}});
 const feedbackPayload={category:'bug',title:'反馈标题',description:'反馈描述内容超过十个字',includeEnv:true};
 await desktop.feedbackSubmit(feedbackPayload);
 assert.deepEqual(calls.at(-1),{command:'feedback_submit',args:{payload:feedbackPayload}});
});

test('QQ 原始 QRC 使用实际词界，保留休止和 XML 实体，片头信息只作行显示', async () => {
 const { encryptQrc } = await import('qrc-decoder');
 const { decodeQqWords } = await import('./qq-lyrics.js');
 const { parseSongLyrics } = await import('./lyrics.js');
 const hex = encryptQrc('<QrcInfos><Lyric_1 LyricType="1" LyricContent="[ti:测试]\n[offset:100]\n[100,800]测试 - 歌手(100,800)\n[1000,2000]A &amp; (1100,350)B(2200,650)\n"/></QrcInfos>');
 const parsed = parseSongLyrics({ timedLines: decodeQqWords(hex) });
 assert.equal(parsed[0].words, undefined);
 assert.deepEqual(parsed[1], { at: .9, text: 'A & B', words: [
   { text: 'A & ', start: 1, end: 1.35 }, { text: 'B', start: 2.1, end: 2.75 },
 ] });
});
