import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateSources, searchGroups } from './aggregate-search.js';

const plugins = ['source', 'lx', 'source'].map((type, i) => ({
  enabled: i !== 2, metadata: { type, name: '源' + i, id: String(i) },
}));
const capabilities = Object.fromEntries(
  ['netease', 'qqmusic', 'local', 'plugin:0', 'plugin:1', 'plugin:2'].map(id => [id, { search: true }])
);
const groups = aggregateSources(plugins, capabilities);
const work = { current: Object.fromEntries(groups.map(({ id }) => [id, { profile: { userId: id } }])) };

test('仅包含可搜索的内置在线源和已启用的 source，排除 LX、本地、停用源', () => {
  assert.deepEqual(groups.map(g => g.id), ['netease', 'qqmusic', 'plugin:0']);
  assert.deepEqual(aggregateSources(plugins, {
    ...capabilities, qqmusic: { search: true, available: false }, netease: { search: false },
  }), [{ id: 'plugin:0', name: '源0' }]);
});

test('并发查询并独立发布，保留组内顺序、同名曲目、原始 ID 和来源', async () => {
  const pending = new Map();
  const published = new Map();
  const done = searchGroups(groups, '歌', id => ({
    search: query => new Promise(resolve => {
      assert.equal(query, '歌');
      pending.set(id, resolve);
    }),
  }), work, (id, value) => published.set(id, value));
  await Promise.resolve();
  assert.equal(pending.size, 3);
  const songs = [{ id: '003', name: '歌' }, { id: 1, name: '歌' }];
  pending.get('qqmusic')({ result: { songs } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...published.keys()], ['qqmusic']);
  for (const id of ['plugin:0', 'netease']) pending.get(id)({ result: { songs } });
  await done;
  for (const { id } of groups) {
    assert.deepEqual(published.get(id).tracks, songs.map(t => ({ ...t, provider: id, accountId: id })));
  }
});

test('抛错与超时只影响自己的分组，正常空结果保留', async () => {
  const results = {};
  await searchGroups(groups, '歌', id => ({
    search() {
      if (id === 'netease') throw Error('连接失败');
      if (id === 'plugin:0') return new Promise(() => {});
      return { result: { songCount: 0 } };
    },
  }), work, (id, value) => { results[id] = value; }, 10);
  assert.deepEqual(results, {
    netease: { error: '连接失败' }, qqmusic: { tracks: [] }, 'plugin:0': { error: '搜索超时' },
  });
});
