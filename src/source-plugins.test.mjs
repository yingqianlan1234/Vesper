import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registry, manifest, inspect, normalizeSources, sourceProvider, activate, enabledSources, supplement } from './source-plugins.js';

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
