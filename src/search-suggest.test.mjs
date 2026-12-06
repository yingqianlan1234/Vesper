import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeSuggestItems,
  buildLocalSuggestions,
  splitHighlightParts,
  createSuggestCache,
} from './search-suggest.js';

test('normalizeSuggestItems 清洗字段、去重并遵守条数上限', () => {
  const items = normalizeSuggestItems(
    {
      items: [
        null,
        { kind: 'song', text: ' ', query: '' },
        { kind: 'song', text: '夜曲', sub: '周杰伦', query: '夜曲 周杰伦' },
        { kind: 'unknown', text: '夜曲(重复)', query: '  夜曲 周杰伦  ' },
        { kind: 'artist', text: '周杰伦', sub: '歌手', query: '周杰伦' },
        { kind: 'album', text: '十一月的萧邦', sub: '周杰伦', query: '十一月的萧邦' },
      ],
    },
    2
  );
  assert.deepEqual(items, [
    { kind: 'song', text: '夜曲', sub: '周杰伦', query: '夜曲 周杰伦' },
    { kind: 'artist', text: '周杰伦', sub: '歌手', query: '周杰伦' },
  ]);
});

test('buildLocalSuggestions 按前缀优先匹配本地歌曲、歌手与专辑', () => {
  const tracks = [
    { id: '1', name: '深夜的歌', artists: [{ name: '甲歌手' }], album: { name: '蓝夜' } },
    { id: '2', name: '夜车', artists: [{ name: '乙歌手' }], album: { name: '夜游集' } },
  ];
  const res = buildLocalSuggestions(tracks, '夜', 8);
  assert.equal(res[0].kind, 'song');
  assert.equal(res[0].text, '夜车');
  assert(res.some(x => x.kind === 'album' && x.text === '夜游集'));
  assert(res.some(x => x.kind === 'song' && x.text === '深夜的歌'));
  assert.deepEqual(buildLocalSuggestions(tracks, '   ', 8), []);
});

test('splitHighlightParts 安全切分高低亮片段且忽略大小写', () => {
  assert.deepEqual(splitHighlightParts('Night Radio', 'night'), [
    { text: 'Night', hit: true },
    { text: ' Radio', hit: false },
  ]);
  assert.deepEqual(splitHighlightParts('夜曲·夜', '夜'), [
    { text: '夜', hit: true },
    { text: '曲·', hit: false },
    { text: '夜', hit: true },
  ]);
});

test('createSuggestCache 支持 TTL 过期与 LRU 容量上限', () => {
  const cache = createSuggestCache(1000, 2);
  cache.set('netease:a', [{ kind: 'song', text: 'A', sub: '', query: 'A' }], 100);
  cache.set('netease:b', [{ kind: 'song', text: 'B', sub: '', query: 'B' }], 200);
  assert.equal(cache.get('netease:a', 300)?.[0]?.text, 'A');
  cache.set('netease:c', [{ kind: 'song', text: 'C', sub: '', query: 'C' }], 400);
  assert.equal(cache.get('netease:b', 500), null);
  assert.equal(cache.get('netease:a', 500)?.[0]?.text, 'A');
  assert.equal(cache.get('netease:a', 1500), null);
});
