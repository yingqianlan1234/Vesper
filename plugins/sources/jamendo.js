/**
 * @type source
 * @id jamendo
 * @name Jamendo
 * @description 搜索、歌单和播放，无歌词。需填写 CONFIG.client_id 后本地导入。
 * @version 1.0.0
 * @author Vesper
 * @homepage https://developer.jamendo.com/v3.0/
 */

// 在 jamendo.com 开发者门户申请后，仅在本地副本填写，保存并重新导入。
const CONFIG = {client_id: ''};

async function queryApi(path, params) {
  const client = CONFIG.client_id.trim();
  if (!client) throw Error('请到 jamendo.com 免费申请 client_id，填写 jamendo.js 顶部 CONFIG.client_id 后重新导入');
  const {statusCode, body} = await vesper.request('https://api.jamendo.com/v3.0/' + path +
    '/?format=json&client_id=' + encodeURIComponent(client) + '&' + params);
  if (statusCode !== 200 || body?.headers?.status === 'failed' || !Array.isArray(body?.results))
    throw Error('Jamendo 请求失败，请检查 client_id 和接口额度');
  return body.results;
}
function tracks(rows) {
  return rows.slice(0,1000).filter(r => r.id && r.name).map(r => ({
    id:String(r.id), name:r.name, artists:r.artist_name ? [r.artist_name] : [],
    album:r.album_name || '', duration:Math.max(0, Number(r.duration) || 0)*1000
  }));
}
vesper.register({
  async search({query}) {
    return tracks(await queryApi('tracks','limit=30&search=' + encodeURIComponent(query)));
  },
  async playlist({id}) {
    if (id == null) {
      const rows = await queryApi('playlists','limit=20');
      return rows.slice(0,1000).filter(p => p.id && p.name).map(p => ({id:String(p.id),name:p.name}));
    }
    const rows = await queryApi('playlists/tracks','id=' + encodeURIComponent(id));
    return tracks(rows[0]?.tracks || []);
  },
  lyrics: () => '',
  async 'playback-url'({id}) {
    const [row] = await queryApi('tracks','audioformat=mp32&id=' + encodeURIComponent(id));
    if (typeof row?.audio !== 'string' || !/^https?:\/\/\S+$/.test(row.audio)) throw Error('Jamendo 无可用播放地址');
    return row.audio;
  }
});
