/**
 * @type source
 * @id kuwo
 * @name 酷我音乐
 * @description 搜索、推荐歌单、歌词和播放。匿名接口可能受访问限制。
 * @version 1.0.0
 * @author Vesper
 * @homepage https://www.kuwo.cn/
 */
/* Adapted from Meting providers/kuwo.js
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

async function api(path) {
  const {statusCode, body} = await vesper.request('https://' + path + '&httpsStatus=1', {
    headers:{Referer:'https://www.kuwo.cn/', 'User-Agent':'Mozilla/5.0'}
  });
  if (statusCode !== 200 || !body?.data) throw Error('酷我接口不可用，请检查匿名访问限制');
  return body.data;
}
function tracks(rows) {
  if (!Array.isArray(rows)) throw Error('酷我歌曲列表无效');
  return rows.slice(0,1000).filter(r => r.rid && r.name).map(r => ({
    id:String(r.rid), name:r.name, artists:(r.artist || '').split('&').map(s => s.trim()).filter(Boolean),
    album:r.album || '', duration:Math.max(0, Number(r.duration) || 0)*1000
  }));
}
vesper.register({
  async search({query}) {
    const data = await api('www.kuwo.cn/api/www/search/searchMusicBykeyWord?pn=1&rn=30&key=' + encodeURIComponent(query));
    return tracks(data.list);
  },
  async playlist({id}) {
    if (id == null) {
      const data = await api('www.kuwo.cn/api/www/playlist/getRcmPlayList?pn=1&rn=20&order=hot');
      if (!Array.isArray(data.data)) throw Error('酷我推荐歌单不可用');
      return data.data.slice(0,1000).filter(p => p.id && p.name).map(p => ({id:String(p.id),name:p.name}));
    }
    const data = await api('www.kuwo.cn/api/www/playlist/playListInfo?pn=1&rn=50&pid=' + encodeURIComponent(id));
    return tracks(data.musicList);
  },
  async lyrics({id}) {
    const data = await api('m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=' + encodeURIComponent(id));
    const pad = n => String(n).padStart(2,'0');
    return (data.lrclist || []).filter(r => Number(r.time) >= 0 && r.lineLyric).map(r => {
      const t = Math.round(Number(r.time) * 100);
      return '[' + pad(Math.floor(t/6000)) + ':' + pad(Math.floor(t/100)%60) + '.' + pad(t%100) + ']' + r.lineLyric;
    }).join('\n');
  },
  async 'playback-url'({id}) {
    const {url} = await api('www.kuwo.cn/api/v1/www/music/playUrl?type=music&mid=' + encodeURIComponent(id));
    if (typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url)) throw Error('酷我无可用播放地址');
    return url;
  }
});
