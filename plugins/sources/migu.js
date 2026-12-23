/**
 * @type source
 * @id migu
 * @name 咪咕音乐
 * @description 搜索和公开 JSON 取链，无歌词。歌单仅提供关键词合集及按已知 ID 读取首页。
 * @version 1.0.0
 * @author Vesper
 * @homepage https://music.migu.cn/
 */

const app = 'https://c.musicapp.migu.cn/';
async function get(url) {
  const {statusCode, body} = await vesper.request(url, {
    headers:{Origin:'https://h5.nf.migu.cn', Referer:'https://h5.nf.migu.cn/'}
  });
  if (statusCode !== 200 || !body || typeof body !== 'object') throw Error('咪咕未返回可用 JSON');
  return body;
}
function tracks(rows) {
  if (!Array.isArray(rows)) throw Error('咪咕歌曲列表不可用');
  const result = [];
  for (const row of rows.slice(0,1000)) {
    const name = row.name || row.songName;
    if (!name || !row.contentId || !row.copyrightId) continue;
    const formats = [row.rateFormats, row.audioFormats, row.newRateFormats].flat().filter(Boolean);
    const format = ['PQ','HQ','SQ'].map(t => formats.find(f => f.formatType === t)).find(Boolean);
    if (formats.length && !format) continue;
    const id = JSON.stringify([row.contentId, row.copyrightId, format?.resourceType || '2', format?.formatType || 'PQ']);
    const seconds = String(row.duration || 0).split(':').reduce((n,v) => n*60 + Number(v),0);
    result.push({
      id, name, artists:(row.singers || row.singerList || []).map(s => s.name).filter(Boolean),
      album:typeof row.album === 'string' ? row.album : row.albums?.[0]?.name || '',
      duration:Number.isFinite(seconds) ? Math.max(0,seconds)*1000 : 0
    });
  }
  return result;
}
async function search({query}) {
  const flags = encodeURIComponent(JSON.stringify({song:1,album:0,singer:0,tagSong:1,mvSong:0,bestShow:1}));
  const body = await get(app + 'v1.0/content/search_all.do?pageNo=1&pageSize=20&isCopyright=1&sort=1&searchSwitch=' +
    flags + '&text=' + encodeURIComponent(query));
  return tracks(body.songResultData?.result);
}
vesper.register({
  search,
  async playlist({id}) {
    if (id == null) return [{id:'q:钢琴',name:'钢琴（关键词）'},{id:'q:民谣',name:'民谣（关键词）'}];
    if (String(id).startsWith('q:')) return search({query:id.slice(2)});
    const body = await get('https://app.c.nf.migu.cn/MIGUM3.0/resource/playlist/song/v2.0?pageNo=1&pageSize=50&playlistId=' + encodeURIComponent(id));
    return tracks(body.data?.songList);
  },
  lyrics: () => '',
  async 'playback-url'({id}) {
    const [content, copyright, resource, tone] = JSON.parse(id).map(encodeURIComponent);
    const body = await get(app + 'strategy/listen-url/h5/v2.4?netType=01&scene=&contentId=' + content +
      '&copyrightId=' + copyright + '&resourceType=' + resource + '&toneFlag=' + tone + '&lowerQualityContentId=' + content);
    const url = body.data?.url;
    if (typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url)) throw Error('咪咕无可用播放地址');
    return url;
  }
});
