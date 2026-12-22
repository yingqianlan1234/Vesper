/**
 * @type source
 * @id itunes-preview
 * @name iTunes 试听
 * @description 搜索 iTunes 公开试听片段，歌词来自 LRCLIB。
 * @version 1.0.0
 * @author Vesper
 * @homepage https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/
 */
const get = async url => {
  const { statusCode, body } = await vesper.request(url);
  if (statusCode === 404) return null;
  if (statusCode !== 200) throw Error('HTTP ' + statusCode);
  return body;
};
const search = async ({query}) => {
  const data = await get('https://itunes.apple.com/search?media=music&entity=song&limit=20&term=' + encodeURIComponent(query));
  return data.results.filter(row => row.previewUrl).map(row => ({
    id: row.trackId, name: row.trackName, artists: [row.artistName],
    album: row.collectionName, duration: 30000,
  }));
};
const lookup = async id => {
  const data = await get('https://itunes.apple.com/lookup?id=' + encodeURIComponent(id));
  if (!data?.results?.length) throw Error('未找到歌曲');
  return data.results[0];
};
vesper.register({
  search,
  playlist: ({id}) => id ? search({query:id}) : [{id:'jazz piano',name:'爵士钢琴'}, {id:'classical guitar',name:'古典吉他'}],
  async lyrics({id}) {
    const row = await lookup(id);
    const data = await get('https://lrclib.net/api/get?artist_name=' + encodeURIComponent(row.artistName) +
      '&track_name=' + encodeURIComponent(row.trackName));
    return data?.syncedLyrics || '';
  },
  async 'playback-url'({id}) {
    return (await lookup(id)).previewUrl;
  }
});
