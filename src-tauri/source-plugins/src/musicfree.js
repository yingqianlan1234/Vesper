(factory, load, crypto) => {
  const CryptoJS = crypto(vesper.codec)
  delete vesper.codec
  async function axios(url, options = {}) {
    const config = typeof url === 'string' ? {...options, url} : url
    const {method = 'GET', headers, params, data, responseType, validateStatus} = config
    if (![undefined,'text','json'].includes(responseType)) throw Error('不支持该 responseType')
    if (config.paramsSerializer || config.transformRequest || config.transformResponse || config.adapter)
      throw Error('不支持自定义 axios 序列化或适配器')
    let target = config.url.split('#')[0]
    if (config.baseURL && !/^https?:\/\//i.test(target))
      target = config.baseURL.replace(/\/$/, '') + '/' + target.replace(/^\//, '')
    const pairs = []
    for (const [key, value] of Object.entries(params || {})) {
      if (value == null) continue
      const array = Array.isArray(value)
      for (const v of array ? value : [value]) {
        if (typeof v === 'object') throw Error('不支持嵌套 params')
        pairs.push(encodeURIComponent(key) + (array ? '[]' : '') + '=' + encodeURIComponent(v))
      }
    }
    if (pairs.length) target += (target.includes('?') ? '&' : '?') + pairs.join('&')
    const r = await vesper.request(target, {method:method.toUpperCase(), headers, body:data})
    const response = {data:responseType === 'text' ? r.rawBody : r.body, status:r.statusCode,
      statusText:r.statusMessage, headers:r.headers, config}
    if (validateStatus !== null && !(validateStatus ? validateStatus(response.status) : response.status >= 200 && response.status < 300))
      throw Object.assign(Error('HTTP ' + response.status), {response})
    return response
  }
  axios.get = (url, config) => axios(url, {...config, method:'GET'})
  axios.post = (url, data, config) => axios(url, {...config, method:'POST', data})
  axios.request = axios
  const dayjs = {
    unix(seconds) {
      const date = new Date(Number(seconds) * 1000)
      return {format(pattern) {
        if (pattern !== 'YYYY-MM-DD') throw Error('不支持该日期格式')
        if (isNaN(date.getTime())) return 'Invalid Date'
        const pad = n => String(n).padStart(2,'0')
        return String(date.getFullYear()).padStart(4,'0') + '-' + pad(date.getMonth()+1) + '-' + pad(date.getDate())
      }}
    }
  }
  const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'}
  const decode = text => text.replace(/&(amp|lt|gt|quot|apos|nbsp|#(?:[xX][\da-fA-F]+|\d+));/g, (_, key) => {
    if (key[0] !== '#') return entities[key]
    const cp = Number(key.slice(1).replace(/^x/i,'0x'))
    return !cp || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '\ufffd' : String.fromCodePoint(cp)
  })
  const libraries = new Map([['axios',axios], ['crypto-js',CryptoJS], ['cheerio',{load}], ['dayjs',dayjs], ['he',{decode}]])
  for (const lib of libraries.values()) lib.default = lib
  globalThis.env = {getUserVariables: () => ({})}
  const module = {exports:{}}
  factory.call(module.exports, module, module.exports, name => {
    if (!libraries.has(name)) throw Error('不支持模块 ' + name)
    return libraries.get(name)
  })
  const p = module.exports
  if (!['platform','version','author'].every(k => typeof p?.[k] === 'string' && p[k].trim() && p[k].length <= 512)
      || typeof p.search !== 'function' || typeof p.getMediaSource !== 'function')
    throw Error('MusicFree 缺少元信息或核心接口')
  const {platform, version, author, description} = p
  const list = r => Array.isArray(r) ? r : r?.musicList ?? r?.data ?? []
  // 该版酷我把数字时长预乘了 1000，音质表也没有 standard。
  const kw = platform === '酷我音乐' && version === '2025.09.16'
  function duration(value) {
    if (kw && /^\d+:\d{2}$/.test(value)) {
      const [min, sec] = value.split(':').map(Number)
      return (min * 60 + sec) * 1000
    }
    return Math.max(0, Math.round(Number(value) * (kw ? 1 : 1000)) || 0)
  }
  const tracks = r => list(r).slice(0,1000).flatMap(item => {
    if (item?.id == null || !item.title?.trim()) return []
    const id = JSON.stringify({...item, platform})
    if (id.length > 16384) return []
    return [{id, name:item.title, artists:item.artist ? [item.artist] : [],
      album:item.album, duration:duration(item.duration)}]
  })
  vesper.register({
    metadata:{platform,version,author,description},
    async search({query}) { return tracks(await p.search(query, 1, 'music')) },
    async 'playback-url'({id}) {
      const result = await p.getMediaSource(JSON.parse(id), kw ? 'high' : 'standard')
      if (!result?.url) throw Error('没有可用播放链接')
      return result.url
    },
    async lyrics({id}) {
      const result = await p.getLyric?.(JSON.parse(id))
      return typeof result === 'string' ? result : result?.rawLrc || ''
    },
    async playlist({id}) {
      if (id == null) {
        if (!p.getTopListDetail) return []
        const groups = await p.getTopLists?.() || []
        return groups.flatMap(group => group.data || [group]).slice(0,1000)
          .map(item => ({id:JSON.stringify(['top',item]), name:item.title || item.name}))
          .filter(row => row.name && row.id.length <= 16384)
      }
      const [type,item] = JSON.parse(id)
      switch (type) {
        case 'top': return tracks(await p.getTopListDetail?.(item, 1))
        case 'album': return tracks(await p.getAlbumInfo?.(item, 1))
        case 'sheet': return tracks(await p.getMusicSheetInfo?.(item, 1))
        case 'import': return tracks(await p.importMusicSheet?.(item))
        default: return []
      }
    }
  })
}
