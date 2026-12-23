import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registry, manifest, inspect, normalizeSources, sourceProvider, activate, enabledSources, supplement } from './source-plugins.js';

import { playbackSession, resolveOnline } from './playback-session.js';

const bytes = readFileSync('plugins/examples/itunes.js');
const [entry] = registry(JSON.parse(readFileSync('plugins/index.json')));
const sample = await inspect(bytes, entry);
const wy = {type:'music',name:'网易',actions:['musicUrl'],qualitys:['128k','320k','fake']};

test('市场与本地导入校验相同字节，拒绝摘要和身份错配', async () => {
  assert.deepEqual(await inspect(bytes), sample);
  await assert.rejects(inspect(Buffer.concat([bytes,Buffer.from(' ')]),entry), /SHA-256/);
  await assert.rejects(inspect(bytes,{...entry,id:'other'}), /不符/);
  assert.throws(() => registry([entry,entry]));
  assert.throws(() => registry([{...entry,url:'file:///a'}]));
  await assert.rejects(inspect(new Uint8Array(1048577)));
});
test('LX 接受 /*! 头部', async () => {
  const {metadata} = await inspect(readFileSync('plugins/lx/xinghai.js'));
  assert.equal(metadata.type, 'lx');
  assert.equal(metadata.homepage, 'https://zddyr.top/');
});
test('LX 可省略主页，提供时仍限制长度', () => {
  const header = sample.script.replace('@type source', '@type lx');
  assert.equal(manifest(header.replace(/^.*@homepage.*$/m, ''), sample.sha256).homepage, '');
  assert.throws(() => manifest(header.replace('@homepage ', '@homepage ' + 'a'.repeat(513)), sample.sha256));
});
test('全功能插件仍要求 /** 头部和全部必填字段', () => {
  assert.throws(() => manifest(sample.script.replace('/**', '/*!'), sample.sha256));
  for (const key of ['name', 'description', 'author', 'homepage', 'version', 'id']) {
    const script = sample.script.replace(new RegExp('^.*@' + key + ' .*$', 'm'), '');
    assert.throws(() => manifest(script, sample.sha256), key);
  }
});
test('LX 严格头字段、社区夹具与来源白名单', async () => {
  assert.throws(() => manifest('/** @name 只有名称 */', 'abc'));
  for (const file of ['hyw','qingliang']) {
    const plugin = await inspect(readFileSync('tests/fixtures/lx/' + file + '.js'));
    assert.equal(plugin.metadata.type, 'lx');
    const active = await activate(plugin, async () => ({wy,xm:wy,tx:{...wy,actions:['lyrics']}}));
    assert.deepEqual(Object.keys(active.sources),['wy']);
    assert.deepEqual(active.sources.wy.qualitys,['128k','320k']);
    assert.deepEqual(enabledSources([active]),[]);
  }
  assert.throws(() => normalizeSources({kg:{...wy,qualitys:['bad']}}));
});
test('LX 多动作音源只保留 musicUrl', () => {
  for (const actions of [['musicUrl','lyric','pic'], ['lyric','musicUrl','pic']]) {
    assert.deepEqual(normalizeSources({wy:{...wy,actions}}).wy.actions, ['musicUrl']);
  }
});
test('LX 唯一音源缺少 musicUrl 时拒绝激活', () => {
  assert.throws(() => normalizeSources({wy:{...wy,actions:['lyric','pic']}}), /LX 未声明可用音源/);
});
test('LX 白名单外的 qs 即使声明 musicUrl 也被过滤', () => {
  assert.throws(() => normalizeSources({qs:wy}), /LX 未声明可用音源/);
});
test('四件套映射并丢弃脚本提供的额外网络地址', async () => {
  const item = {id:1,name:'曲目',artists:['歌手'],album:'专辑',duration:30000, picUrl:'http://localhost'};
  const provider = sourceProvider(sample, async (_,method,input) => {
    if (method === 'lyrics') return '[00:01]词';
    if (method === 'playback-url') return 'https://example.org/audio';
    return method === 'playlist' && !input.id ? [{id:2,name:'单'}] : [item];
  }, url => url);
  const tracks = (await provider.search('词')).result.songs;
  assert.deepEqual(tracks,[{id:1,name:'曲目',artists:[{name:'歌手'}],album:{name:'专辑'},duration:30000}]);
  assert.deepEqual(await provider.getPlaylists(),[{id:2,name:'单'}]);
  assert.deepEqual((await provider.getPlaylistTracks(2)).songs,tracks);
  assert.equal(await provider.getLyrics(1),'[00:01]词');
  assert.equal(await provider.resolvePlayback(1),'https://example.org/audio');
});
test('LX 只路由已启用的对应平台，避免泄露账号和会话', async () => {
  const plugin = {enabled:true,sources:normalizeSources({wy,tx:wy})};
  for (const [provider,key] of [['netease','wy'],['qqmusic','tx']]) {
    const result = await supplement(provider,{id:9,accountId:7},'lossless',Error(),[plugin],async (_,method,payload) => {
      assert.equal(method,'musicUrl');
      assert.equal(payload.source,key);
      assert.equal(payload.info.type,'320k');
      assert.equal(payload.info.musicInfo.songmid,9);
      assert.ok(!('accountId' in payload.info.musicInfo));
      return 'https://example.org';
    },url => url);
    assert.equal(result,'https://example.org');
  }
  await assert.rejects(supplement('netease',{},null,Error('原始错误'),[{...plugin,enabled:false}]),/原始错误/);
});

test('LX 补链分阶段脱敏，日志写入失败不影响换源', async t => {
  const calls = [];
  const previous = globalThis.window;
  t.after(() => { globalThis.window = previous; });
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (cmd, data) => {
    calls.push([cmd, data]);
    throw Error('写入失败');
  } } };
  const plugins = ['长青', 'Huibq'].map((name, i) => ({
    enabled: true, metadata: {name}, sources: {tx: {qualitys: [i ? '320k' : 'flac']}},
  }));
  const cause = 'TypeError: https://example.org/private\n at secret';
  const run = async p => {
    if (p === plugins[1]) throw cause;
    return 'https://example.org/private';
  };
  const audio = async () => { throw 'HTTP 403'; };
  const expected = [
    {plugin:'长青', stage:'audio', category:'HTTP 403', quality:'flac'},
    {plugin:'Huibq', stage:'run', category:'TypeError', quality:'320k'},
  ];
  await assert.rejects(supplement('qqmusic',{id:'secret'},'lossless',null,plugins,run,audio), e => {
    assert.equal(e.name, 'SupplementError');
    assert.equal(e.cause, cause);
    assert.equal(e.message, '长青 下载失败（HTTP 403）；Huibq 取链失败（TypeError）');
    assert.deepEqual(e.failures, expected);
    return true;
  });
  assert.deepEqual(calls, [...expected].reverse().map(row => ['log_supplement_failure', row]));
  assert.equal(await supplement('qqmusic',{},'lossless',null,[...plugins].reverse(),run,async () => 'ok'), 'ok');
  assert.equal(calls.length, 3);
});

const racers = ['甲','乙','丙'].map(name => ({
  enabled:true, metadata:{name,type:'lx'}, sources:{tx:{qualitys:['128k']}},
}));

test('并行取链，先拿链接但下载卡住不算赢，迟到失败只留痕', async t => {
  const previous = globalThis.window;
  t.after(() => { globalThis.window = previous; });
  const logs = [];
  globalThis.window = {__TAURI_INTERNALS__:{invoke:async (cmd, row) => logs.push([cmd,row])}};
  const links = racers.map(() => Promise.withResolvers());
  const started = [], downloads = [];
  const slow = Promise.withResolvers();
  const result = supplement('qqmusic',{},null,null,racers,p => {
    started.push(p);
    return links[racers.indexOf(p)].promise;
  }, url => {
    downloads.push(url);
    return url === 'a' ? slow.promise : '完整音频';
  });
  assert.deepEqual(started, racers);
  links[0].resolve('a');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(downloads, ['a']);
  links[1].resolve('b');
  assert.equal(await result, '完整音频');
  slow.reject(Error('HTTP 522'));
  links[2].resolve('c');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(downloads, ['a','b']);
  assert.equal(await result, '完整音频');
  assert.deepEqual(logs, [['log_supplement_failure',
    {plugin:'甲',stage:'audio',category:'HTTP 522',quality:'128k'}]]);
});

test('60 秒总上限从取链开始，按当前阶段汇总且不重复记录', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const previous = globalThis.window;
  t.after(() => { globalThis.window = previous; });
  const logs = [];
  globalThis.window = {__TAURI_INTERNALS__:{invoke:async (_, row) => logs.push(row)}};
  const link = Promise.withResolvers();
  const stalled = Promise.withResolvers();
  const result = supplement('qqmusic',{},null,null,racers.slice(0,2),
    p => p === racers[0] ? link.promise : stalled.promise, () => stalled.promise);
  t.mock.timers.tick(30000);
  link.resolve('a');
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(29999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(logs.length,0);
  t.mock.timers.tick(1);
  await assert.rejects(result, {name:'SupplementError',message:'甲 下载失败（超时）；乙 取链失败（超时）'});
  stalled.reject(Error('HTTP 522'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(logs.length,2);
});


const resource = url => ({data:[{url}]});

test('QQ VIP、网易云会员及付费单曲并行起跑，官方和 LX 均可先胜', async () => {
  for (const [id, song, winner] of [['qqmusic',{vip:true},1],['netease',{fee:1},0],['netease',{fee:4},1]]) {
    const requests = [Promise.withResolvers(), Promise.withResolvers()];
    const started = [];
    const run = i => () => { started.push(i); return requests[i].promise; };
    const result = resolveOnline(id,song,null,run(0),{},run(1));
    assert.deepEqual(started,[0,1]);
    requests[winner].resolve(resource('first'));
    assert.deepEqual(await result,resource('first'));
    requests[1-winner].reject(Error('late'));
  }
});

test('普通歌只在官方失败后补链，全失败保留官方和各源原因', async t => {
  const old = globalThis.window;
  t.after(() => { globalThis.window = old; });
  globalThis.window = {__TAURI_INTERNALS__:{invoke:async () => {}}};
  let calls = 0;
  const lx = (id,song,level,original) => {
    calls++;
    return supplement(id,song,level,original,racers,async () => { throw Error('HTTP 503'); });
  };
  assert.deepEqual(await resolveOnline('netease',{fee:8},null,async () => resource('ok'),{},lx),resource('ok'));
  assert.equal(calls,0);
  for (const vip of [true,false]) {
    await assert.rejects(resolveOnline('qqmusic',{vip},null,async () => resource(null),{},lx),
      /未获取到播放资源.*甲.*503.*乙.*503.*丙.*503/);
  }
  assert.equal(calls,2);
});

test('下一首预取和重播共用缓存，五分钟过期，恢复强制重新解析', async t => {
  t.mock.timers.enable({apis:['Date'],now:100});
  const session = playbackSession();
  const queue = {index:0,tracks:[1,2,3].map(id => ({id,provider:'netease'}))};
  const calls = [];
  const play = ({id},refresh=false) => session.get(id,async () => {
    calls.push(id);
    return resource('track'+id);
  },() => true,{refresh});
  await session.prefetch(queue,play);
  assert.deepEqual(calls,[2]);
  const next = queue.tracks[1];
  assert.deepEqual(await play(next),resource('track2'));
  await play(next);
  assert.deepEqual(calls,[2]);
  t.mock.timers.tick(300000);
  await play(next);
  await play(next,true);
  assert.deepEqual(calls,[2,2,2]);
});

test('后台 LX 失败静默且串行，暂停后不再下载或启动下一家', async t => {
  const old = globalThis.window;
  t.after(() => { globalThis.window = old; });
  const logs = [];
  globalThis.window = {__TAURI_INTERNALS__:{invoke:async cmd => logs.push(cmd)}};
  const queue = {index:0,tracks:[{}, {provider:'qqmusic'}]};
  const session = playbackSession();
  let runs = 0, downloads = 0, live = true;
  const start = run => session.prefetch(queue,() => supplement('qqmusic',{},null,null,racers,run,
    () => downloads++,{background:true,active:() => live}));
  await start(async () => { runs++; throw Error('HTTP 500'); });
  assert.equal(runs,3);
  await start(async () => { runs++; live = false; return 'late'; });
  assert.equal(runs,4);
  assert.equal(downloads,0);
  assert.deepEqual(logs,[]);
});

test('QQ 新候选替换旧句柄，独立 Blob 仍可复用', async () => {
  const session = playbackSession();
  const calls = [];
  const play = key => session.get(key,async () => {
    calls.push(key);
    return resource(key === 'blob' ? new Blob(['audio']) : key);
  },() => true,{provider:'qqmusic'});
  for (const key of ['blob','a','a','b','a','blob']) await play(key);
  assert.deepEqual(calls,['blob','a','b','a']);
});

test('预取的同步许可仅交付一次，试听和作废请求不入缓存', async () => {
  const session = playbackSession();
  let count = 0;
  const load = async () => ({data:[{url:'ok',listeningPermit:++count}]});
  const get = background => session.get('song',load,() => true,{background});
  await get(true);
  for (const token of [1,2,3]) assert.equal((await get(false)).data[0].listeningPermit,token);
  await session.get('song',async () => resource('stale'),() => false);
  await session.get('song',async () => ({data:[{url:'trial',freeTrialInfo:{end:30}}]}),() => true);
  assert.equal((await get(false)).data[0].listeningPermit,4);
});

const flushStream = () => new Promise(resolve => setImmediate(resolve));
function streamFixture(t, play, open) {
  const previous = globalThis.window;
  t.after(() => { globalThis.window = previous; });
  const calls = [], sources = [];
  const handle = 'http://127.0.0.1:3210/' + 'a'.repeat(32);
  globalThis.window = {__TAURI_INTERNALS__:{invoke:async (cmd, args) => {
    calls.push([cmd, args]);
    if (args.url) return open ? open() : handle;
  }}};
  const element = new EventTarget();
  element.play = () => play(element, sources.length);
  return {calls,sources,handle,start: result => result.start(element, (_, src) => sources.push(src))};
}
const streamBlob = async () => resource(new Blob(['audio']));
const foreground = (run, audio = streamBlob, items = racers.slice(0,1)) =>
  supplement('qqmusic',{},null,null,items,run,audio,{stream:true});

test('流式以 playing 提交，play 返回不提前提交，取消释放一次', async t => {
  let target;
  const f = streamFixture(t, el => { target = el; });
  const result = await foreground(async () => 'https://example.org/a');
  assert.equal(f.calls.length,0);
  const done = f.start(result);
  await flushStream();
  assert.equal(result.lx.committed,false);
  target.dispatchEvent(new Event('playing'));
  await done;
  assert.equal(result.lx.committed,true);
  assert.deepEqual(f.sources,[f.handle]);
  result.lx.cancel();
  result.lx.cancel();
  assert.deepEqual(f.calls.at(-1),['lx_stream',{handle:f.handle}]);
  assert.equal(f.calls.length,2);
});

for (const failure of ['error','NotSupportedError','拒绝','4 秒']) {
  test('流式转同源 Blob · '+failure, async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const f = streamFixture(t,(el,n) => {
      if (n===2) return el.dispatchEvent(new Event('playing'));
      if (failure==='error') el.dispatchEvent(new Event('error'));
      else if (failure!=='4 秒') return Promise.reject(Object.assign(Error(),{name:failure}));
    });
    const result = await foreground(async () => 'a',url => {
      assert.equal(url,'a');
      return streamBlob();
    });
    const done = f.start(result);
    await flushStream();
    if (failure==='4 秒') {
      t.mock.timers.tick(3999);
      await flushStream();
      assert.equal(f.sources.length,1);
      t.mock.timers.tick(1);
    }
    await done;
    assert.equal(f.sources[0],f.handle);
    assert.ok(f.sources[1] instanceof Blob);
    assert.deepEqual(f.calls[1],['lx_stream',{handle:f.handle}]);
  });
}

test('挂载前和下载期间到达的候选按取链顺序保留，解码或下载失败继续', async t => {
  const links = racers.map(() => Promise.withResolvers());
  const f = streamFixture(t,(el,n) => el.dispatchEvent(new Event(n===4?'playing':'error')));
  const waiting = foreground(p => links[racers.indexOf(p)].promise, async url => {
    if (url==='b') { links[0].resolve('a'); return streamBlob(); }
    throw Error('HTTP 503');
  },racers);
  links[1].resolve('b');
  const result = await waiting;
  links[2].resolve('c');
  await flushStream();
  await f.start(result);
  assert.deepEqual(f.calls.flatMap(([,args]) => args.url || []),['b','c','a']);
  assert.equal(f.calls.filter(([cmd]) => cmd==='log_supplement_failure').length,2);
  result.lx.cancel();
});

test('暂停时中止在途开通，迟到句柄释放，不挂载也不下载', async t => {
  const opening = Promise.withResolvers();
  const f = streamFixture(t,() => assert.fail(),() => opening.promise);
  const result = await foreground(async () => 'a',() => assert.fail());
  const done = f.start(result);
  await flushStream();
  result.lx.cancel();
  await assert.rejects(done,{name:'AbortError'});
  opening.resolve(f.handle);
  await flushStream();
  assert.deepEqual(f.sources,[]);
  assert.deepEqual(f.calls.at(-1),['lx_stream',{handle:f.handle}]);
});

test('补链开始后 60 秒到期，不因晚挂载、换源重置，终止宿主 Blob', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const f = streamFixture(t,(el,n) => { if (n===1) el.dispatchEvent(new Event('error')); });
  let key;
  const result = await foreground(async () => 'a',(_,job) => {
    key = job.key;
    return new Promise(() => {});
  },racers.slice(0,2));
  t.mock.timers.tick(50000);
  const done = f.start(result);
  await flushStream();
  t.mock.timers.tick(10000);
  await assert.rejects(done,{name:'SupplementError',message:/甲 下载失败（超时）.*乙 下载失败（超时）/});
  assert.match(key,/^blob:/);
  assert.ok(f.calls.some(([,args]) => args.handle===key));
  assert.equal(f.sources.length,1);
});

test('已开通但尚未 playing 时取消，迟到事件不提交也不启动 Blob', async t => {
  let element;
  const f = streamFixture(t,el => { element = el; return new Promise(() => {}); });
  const result = await foreground(async () => 'a',() => assert.fail());
  const done = f.start(result);
  await flushStream();
  result.lx.cancel();
  await assert.rejects(done,{name:'AbortError'});
  element.dispatchEvent(new Event('playing'));
  assert.equal(result.lx.committed,false);
  assert.deepEqual(f.calls.at(-1),['lx_stream',{handle:f.handle}]);
});
