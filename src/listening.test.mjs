import test from 'node:test';
import assert from 'node:assert/strict';
import {ListeningTracker} from './listening.js';
const song={provider:'netease',accountId:'a',trackId:1};
test('仅累计连续播放；暂停、缓冲、拖动与异常跳变不累计',()=>{const t=new ListeningTracker();t.start(song);t.resume(0,0);t.progress(1,1000);t.interrupt();t.progress(10,10000);assert.equal(t.snapshot().seconds,1);t.resume(10,10000);t.progress(11,11000);t.progress(200,12000);t.progress(201,13000);assert.equal(t.snapshot().seconds,3);t.interrupt();t.resume(15,15000);t.progress(16,16000);assert.equal(t.snapshot().seconds,4);});
test('倍速按真实经过的播放时间统计，异常和长间隔保守忽略',()=>{const t=new ListeningTracker();t.start(song);t.resume(0,0,2);t.progress(2,1000,2);assert.equal(t.snapshot().seconds,1);t.progress(8,2000,2);t.progress(20,12000,2);assert.equal(t.snapshot().seconds,1);t.progress(21,13000,1);assert.equal(t.snapshot().seconds,1);});
test('开关默认关闭；同一会话只结算一次，同歌后续重听为新的会话',()=>{const t=new ListeningTracker();const play=(account,track)=>{t.start({...song,accountId:account,trackId:track});t.resume(0,0);for(let i=1;i<=31;i++)t.progress(i,i*1000);return t.settle()};assert.equal(play('a',1),null);t.setReportingAllowed(true);assert.equal(play('a',1).seconds,31);assert.equal(t.settle(),null);const replay=play('a',1);assert.equal(replay.accountId,'a');assert.notEqual(replay.sessionId,2);assert.equal(play('b',1).accountId,'b');t.setReportingAllowed(false);assert.equal(play('b',2),null);});
test('账号清理使旧会话失效；访客和其他来源无上报候选',()=>{const t=new ListeningTracker();t.setReportingAllowed(true);t.start(song);t.resume(0,0);t.progress(1,1000);t.clear();assert.equal(t.settle(),null);t.start({...song,accountId:null});t.resume(0,0);for(let i=1;i<=31;i++)t.progress(i,i*1000);assert.equal(t.settle(),null);t.start({...song,provider:'qqmusic'});t.resume(0,0);for(let i=1;i<=31;i++)t.progress(i,i*1000);assert.equal(t.settle(),null);});

test('中途关闭后重新开启不补报当前歌曲',()=>{const t=new ListeningTracker();t.setReportingAllowed(true);t.start(song);t.resume(0,0);for(let i=1;i<=31;i++)t.progress(i,i*1000);t.setReportingAllowed(false);t.setReportingAllowed(true);assert.equal(t.settle(),null);});

test('诊断默认关闭，只返回脱敏统计并不暴露歌曲、账号、来源或 URL',()=>{
 const t=new ListeningTracker();t.start({provider:'netease',accountId:'private-account',trackId:'private-song',source:'fm'});
 assert.equal(t.diagnosticSnapshot(),null);t.setDiagnosticsEnabled(true);t.resume(0,0);t.progress(1,1000);t.interrupt('pause');t.resume(1,2000);t.progress(2,3000);t.interrupt('buffering');t.resume(2,4000);t.interrupt('seek');
 const d=t.diagnosticSnapshot();assert.deepEqual(Object.keys(d).sort(),['sessionId','mediaSeconds','validSeconds','pauses','buffering','seeks','thresholdReached'].sort());assert.equal(d.mediaSeconds,2);assert.equal(d.validSeconds,2);assert.equal(d.pauses,1);assert.equal(d.buffering,1);assert.equal(d.seeks,1);assert(!JSON.stringify(d).includes('private'));assert.equal(d.thresholdReached,false);t.setDiagnosticsEnabled(false);assert.equal(t.diagnosticSnapshot(),null);
});
test('诊断中途开启只统计之后区间，阈值表示整个会话',()=>{const t=new ListeningTracker();t.start(song);t.resume(0,0);for(let i=1;i<=30;i++)t.progress(i,i*1000);t.setDiagnosticsEnabled(true);t.progress(31,31000);assert.equal(t.diagnosticSnapshot().validSeconds,1);assert.equal(t.diagnosticSnapshot().thresholdReached,true);});
test('自然结束同一次会话只结算一次，同歌重听拥有新会话及账号隔离',()=>{const t=new ListeningTracker();t.setDiagnosticsEnabled(true);t.setReportingAllowed(true);t.start({...song,source:'fm'});t.resume(0,0);for(let i=1;i<=31;i++)t.progress(i,i*1000);const first=t.settle();assert.equal(t.settle(),null);assert.equal(t.session.source,'fm');t.start({...song,source:'library'});assert.notEqual(t.diagnosticSnapshot().sessionId,first.sessionId);assert.equal(t.diagnosticSnapshot().validSeconds,0);t.clear();assert.equal(t.diagnosticSnapshot(),null);});

test('曲库资格排除试听、云盘、本地和 QQ', async () => {
  const {isNeteaseCatalogListen} = await import('./listening.js');
  assert(isNeteaseCatalogListen(song, 'fm'));
  for (const track of [
    {...song, provider: 'qqmusic'}, {...song, provider: 'local'},
    {...song, isCloud: true}, {...song, variant: 'cloud'}, {...song, t: 1},
  ]) assert(!isNeteaseCatalogListen(track, 'search'));
  assert(!isNeteaseCatalogListen(song, 'cloud'));
  assert(!isNeteaseCatalogListen(song, 'search', true));
});

test('仅发有许可的本次实际秒数，重复结束不补发，重听用新许可', () => {
  const tracker = new ListeningTracker();
  const submitted = [];
  tracker.setReportSink(report => submitted.push(report));
  const play = (opts, elapsed = 35) => {
    tracker.start({...song, ...opts});
    tracker.resume(0, 0);
    for (let i = 1; i <= elapsed; i++) tracker.progress(i, i * 1000);
    tracker.settle(true);
    tracker.settle(true);
  };
  play({permit:'disabled'});
  tracker.setReportingAllowed(true);
  play({permit:'trial', reportable:false});
  play({permit:'short'}, 29);
  play({permit:'first',sourceId:'123'});
  play({permit:'replay'});
  assert.deepEqual(submitted, [
    {accountId:'a',permit:'short',action:'startplay',sourceId:null},
    {accountId:'a',permit:'first',action:'startplay',sourceId:123},
    {accountId:'a',permit:'first',action:'play',seconds:35,ended:true},
    {accountId:'a',permit:'replay',action:'startplay',sourceId:null},
    {accountId:'a',permit:'replay',action:'play',seconds:35,ended:true},
  ]);
});

test('云盘歌曲经自建歌单保存和恢复后仍保持禁止上报标记', async () => {
  const {isNeteaseCatalogListen} = await import('./listening.js');
  const {sanitizeCustomTrack, hydrateCustomTrack} = await import('./custom-playlists.js');
  const saved = sanitizeCustomTrack({provider: 'netease', id: 42, name: '云盘曲目', t: 1});
  assert.equal(saved.isCloud, true);
  const restored = hydrateCustomTrack(saved, {netease: {profile: {userId: 7}}});
  assert.equal(restored.isCloud, true);
  assert.equal(isNeteaseCatalogListen(restored, 'custom-playlist'), false);

  const normalSaved = sanitizeCustomTrack({provider: 'netease', id: 43, name: '正常曲目', t: 0});
  assert.equal(normalSaved.isCloud, undefined);
  const normalRestored = hydrateCustomTrack(normalSaved, {netease: {profile: {userId: 7}}});
  assert.equal(isNeteaseCatalogListen(normalRestored, 'custom-playlist'), true);
});
