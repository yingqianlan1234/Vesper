/**
 * @type source
 * @id kugou
 * @name 酷狗音乐
 * @description 搜索、精选歌单、歌词和免登录取链，仅限公开可播歌曲。
 * @version 1.0.0
 * @author Vesper
 * @homepage https://www.kugou.com/
 */
/* Adapted from Meting providers/kugou.js
MIT License

Copyright (c) 2018 METO <i@i-meto.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

*/

// Tracker 只签 ASCII 文件 hash 加固定后缀，MD5 填充后恰好一块。
function trackerKey(hash) {
  const text = hash + 'kgcloudv2';
  if (!/^[a-f0-9]{1,46}$/i.test(hash)) throw Error('酷狗文件 hash 无效');
  const words = new Uint32Array(16);
  for (let i = 0; i <= text.length; i++)
    words[i >> 2] |= (i === text.length ? 128 : text.charCodeAt(i)) << (8 * (i % 4));
  words[14] = text.length * 8;
  const seed = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  const shifts = [7,12,17,22, 5,9,14,20, 4,11,16,23, 6,10,15,21];
  let [a,b,c,d] = seed;
  for (let i = 0; i < 64; i++) {
    const round = i >> 4;
    const f = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
    const j = [i, 5*i+1, 3*i+5, 7*i][round] % 16;
    const s = shifts[4*round + i%4];
    const x = a + f + words[j] + Math.floor(Math.abs(Math.sin(i+1)) * 2**32);
    [a,b,c,d] = [d, (b + ((x << s) | (x >>> (32-s)))) | 0, b, c];
  }
  return [a,b,c,d].map((v,i) => [0,8,16,24].map(s =>
    (((v + seed[i]) >>> s) & 255).toString(16).padStart(2,'0')).join('')).join('');
}

function decodeLrc(content) {
  let bits = 0, count = 0, encoded = '';
  for (const ch of content.replace(/[\s=]/g, '')) {
    const v = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(ch);
    if (v < 0) throw Error('酷狗歌词编码无效');
    bits = (bits << 6) | v;
    count += 6;
    if (count >= 8) {
      count -= 8;
      encoded += '%' + ((bits >>> count) & 255).toString(16).padStart(2,'0');
    }
  }
  return decodeURIComponent(encoded);
}

async function api(path, body) {
  const res = await vesper.request('http://' + path, {
    headers: {'User-Agent':'IPhone-8990-searchSong'}, ...(body ? {method:'POST', body} : {})
  });
  if (res.statusCode !== 200 || !res.body) throw Error('酷狗请求失败 ' + res.statusCode);
  return res.body;
}
async function page(path) {
  const data = await api('mobilecdn.kugou.com/api/v3/' + path + '&area_code=1&plat=2&page=1&pagesize=30&version=8990');
  if (!Array.isArray(data.data?.info)) throw Error('酷狗列表不可用');
  return data.data.info.slice(0,1000);
}
function tracks(rows) {
  return rows.filter(r => r.hash && (r.songname || r.songName || r.filename || r.fileName)).map(r => {
    const parts = (r.filename || r.fileName || '').split(' - ');
    return {
      id:r.hash, name:r.songname || r.songName || parts.slice(1).join(' - ') || parts[0],
      artists:r.authors?.length ? r.authors.map(a => a.author_name).filter(Boolean)
        : (r.singername || (parts.length > 1 ? parts[0] : '')).split('、').filter(Boolean),
      album:r.album_name || '', duration:Math.max(0, Number(r.duration) || 0)*1000
    };
  });
}
vesper.register({
  async search({query}) {
    return tracks(await page('search/song?api_ver=1&correct=1&tag=1&sver=5&showtype=10&keyword=' + encodeURIComponent(query)));
  },
  async playlist({id}) {
    if (id != null) return tracks(await page('special/song?specialid=' + encodeURIComponent(id)));
    return (await page('special/list?sort=3')).filter(r => r.specialid && r.specialname)
      .map(r => ({id:String(r.specialid), name:r.specialname}));
  },
  async lyrics({id}) {
    const result = await api('krcs.kugou.com/search?keyword=%20-%20&ver=1&client=mobi&man=yes&hash=' + encodeURIComponent(id));
    const hit = result.candidates?.[0];
    if (!hit) return '';
    const data = await api('lyrics.kugou.com/download?charset=utf8&client=mobi&fmt=lrc&ver=1&id=' +
      encodeURIComponent(hit.id) + '&accesskey=' + encodeURIComponent(hit.accesskey));
    return decodeLrc(data.content || '');
  },
  async 'playback-url'({id}) {
    const result = await api('media.store.kugou.com/v1/get_res_privilege', {
      relate:1, userid:'0', vip:0, appid:1000, token:'', behavior:'download', area_code:'1',
      clientver:'8990', resource:[{id:0,type:'audio',hash:id}]
    });
    const goods = result.data?.[0]?.relate_goods || [];
    const best = goods.filter(g => g.hash && g.info?.bitrate > 0 && g.info.bitrate <= 320)
      .sort((a,b) => b.info.bitrate - a.info.bitrate)[0];
    if (!best) throw Error('酷狗无可用音质');
    const res = await api('trackercdn.kugou.com/i/v2/?pid=3&behavior=play&cmd=25&version=8990&hash=' +
      best.hash + '&key=' + trackerKey(best.hash));
    const url = Array.isArray(res.url) ? res.url[0] : res.url;
    if (!/^https?:\/\/\S+$/.test(url)) throw Error('酷狗无可用播放地址');
    return url;
  }
});
