import test from 'node:test';
import assert from 'node:assert/strict';
import { accentFromPixels, extractAccent, lyricPaletteStyle } from './accent.js';
import {playlistCoverUrl,artworkUrl,songAlbum} from './cover.js';
test('歌单封面仅升级可信网易图片并拒绝不安全地址',()=>{
 assert.equal(playlistCoverUrl('http://p1.music.126.net/example.jpg?x=1'),'https://p1.music.126.net/example.jpg?x=1');
 assert.equal(playlistCoverUrl('https://p1.music.126.net/example.jpg'),'https://p1.music.126.net/example.jpg');
 for(const value of ['http://example.invalid/image','javascript:alert(1)','https://user:pass@example.invalid/image',null,'']) assert.equal(playlistCoverUrl(value),null);
});
test('歌曲封面保留已有参数并兼容专辑字段',()=>{
 assert.equal(artworkUrl('http://p1.music.126.net/test.jpg',80),'https://p1.music.126.net/test.jpg?param=80y80');
 assert.equal(artworkUrl('https://p1.music.126.net/test.jpg?token=abc',80),'https://p1.music.126.net/test.jpg?token=abc');
 assert.equal(artworkUrl('https://y.gtimg.cn/test.jpg',80),'https://y.gtimg.cn/test.jpg');
 assert.equal(artworkUrl('https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB1.jpg',80),'https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB1.jpg');
 assert.equal(artworkUrl('https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB1.jpg',500),'https://y.gtimg.cn/music/photo_new/T002R500x500M000ALB1.jpg');
 assert.equal(artworkUrl('https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB1.jpg',800),'https://y.gtimg.cn/music/photo_new/T002R800x800M000ALB1.jpg');
 assert.equal(artworkUrl('https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB1.jpg?token=1',500),'https://y.gtimg.cn/music/photo_new/T002R300x300M000ALB1.jpg?token=1');
 assert.equal(songAlbum({album:{name:'合成'},al:{picUrl:'http://p1.music.126.net/test.jpg'}}).picUrl,'http://p1.music.126.net/test.jpg');
});
test('内嵌封面 data URI 仅放行安全栅格图并拒绝矢量和异常地址',()=>{
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
 const jpg='data:image/jpeg;base64,/9j/4AAQSkZJRg==';
 const webp='data:image/webp;base64,UklGRh4AAABXRUJQVlA4';
 assert.equal(artworkUrl(png,500),png);
 assert.equal(artworkUrl(jpg,80),jpg);
 assert.equal(artworkUrl(webp,800),webp);
 for(const bad of [
  'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
  'data:text/html;base64,PHNjcmlwdD4=',
  'data:image/png;base64,not-valid!@#',
  'data:image/png;utf8,raw',
  `data:image/png;base64,${'A'.repeat(3_000_005)}`,
 ]){
  assert.equal(artworkUrl(bad,500),null);
 }
});


test('歌词从封面主色起步，单色走邻近色，双色走短弧且不改变环境光', () => {
  const red = [194, 48, 74, 255], blue = [103, 154, 201, 255];
  const warm = accentFromPixels(red);
  const cool = accentFromPixels(blue);
  assert.equal(warm.a, '#dd4b60');
  assert.equal(cool.a, '#679ac9');
  assert.equal(warm.lyric.origin, 16);
  assert.equal(cool.lyric.origin, 247);
  assert.equal(warm.lyric.span, -48);
  assert.equal(cool.lyric.span, 48);
  const twoTone = accentFromPixels([...red, ...red, 229, 173, 61, 255]);
  assert.equal(twoTone.a, warm.a);
  assert.equal(twoTone.lyric.origin, warm.lyric.origin);
  assert.equal(twoTone.lyric.span, 65);
  const acrossZero = accentFromPixels([235, 72, 90, 255, 206, 52, 164, 255]);
  assert.equal(acrossZero.lyric.span, -37);
});

test('灰度、透明、弱色和加载失败沿用默认逐字与逐行棱镜', () => {
  const gray = [121, 121, 121, 255];
  const fallback = lyricPaletteStyle(null);
  assert.equal(fallback['--lyric-origin'], 188);
  assert.equal(fallback['--lyric-span'], 168);
  assert.equal(fallback['--lyric-line-span'], 101);
  const tinyLogo = [...Array(99).fill(gray).flat(), 194, 48, 74, 255];
  assert.equal(accentFromPixels(tinyLogo).a, '#dd4b60');
  for (const pixels of [gray, tinyLogo, [255, 0, 0, 0], [153, 145, 139, 255]]) {
    assert.deepEqual(lyricPaletteStyle(accentFromPixels(pixels)), fallback);
  }
});

test('同封面并发请求和缓存命中只读取一次像素，主题和歌词共享结果', async t => {
  const { Image, document } = globalThis;
  t.after(() => {
    if (Image === undefined) delete globalThis.Image; else globalThis.Image = Image;
    if (document === undefined) delete globalThis.document; else globalThis.document = document;
  });
  let reads = 0;
  globalThis.Image = class {
    set src(_) { queueMicrotask(() => this.onload()); }
  };
  globalThis.document = {
    createElement: () => ({ getContext: () => ({
      drawImage() {},
      getImageData() { reads++; return { data: [194, 48, 74, 255] }; },
    }) }),
  };
  const url = 'synthetic:cover';
  const [first, repeat] = await Promise.all([extractAccent(url), extractAccent(url)]);
  assert.ok(first.lyric);
  assert.equal(first, repeat);
  assert.equal(await extractAccent(url), first);
  assert.equal(reads, 1);
});

test('清空封面队列后等待项结束，旧请求不能污染同 ID 的新缓存', async () => {
  const { loadLocalCover, clearLocalCoverCache, getCachedLocalCover } = await import('./local-cover-cache.js');
  const pending = [];
  const fetch = () => new Promise(resolve => pending.push(resolve));
  const tasks = ['a', 'b', 'c', 'd'].map(id => loadLocalCover(id, fetch));
  assert.equal(pending.length, 3);
  clearLocalCoverCache();
  assert.equal(await tasks[3], null);
  const fresh = loadLocalCover('a', () => 'https://example.org/new.jpg');
  pending[1](null);
  assert.equal(await fresh, 'https://example.org/new.jpg');
  pending[0]('https://example.org/old.jpg');
  pending[2](null);
  assert.deepEqual(await Promise.all(tasks), [null, null, null, null]);
  assert.equal(getCachedLocalCover('a'), 'https://example.org/new.jpg');
  assert.equal(pending.length, 3);
  clearLocalCoverCache();
});

test('封面读取同步抛错后允许重试', async () => {
  const { loadLocalCover, clearLocalCoverCache } = await import('./local-cover-cache.js');
  assert.equal(await loadLocalCover('retry', () => { throw Error('读取失败'); }), null);
  assert.equal(await loadLocalCover('retry', () => 'https://example.org/ok.jpg'), 'https://example.org/ok.jpg');
  clearLocalCoverCache();
});
