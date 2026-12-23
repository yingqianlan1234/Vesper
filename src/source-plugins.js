import { streamSession } from './lx-stream.js';
import { invoke } from '@tauri-apps/api/core';

export const registryUrl = 'https://raw.githubusercontent.com/yingqianlan1234/Vesper/main/plugins/index.json';
const storageKey = 'vesper.sourcePlugins.v1';
const idPattern = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const qualities = ['128k', '320k', 'flac', 'flac24bit'];
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const nonempty = value => typeof value === 'string' && value.trim() && value.length <= 512;
const fields = ['name', 'description', 'author', 'homepage', 'version'];

export function manifest(script, hash) {
  const [, opener, header] = /^\s*\/\*([*!])([\s\S]*?)\*\//.exec(script) || [];
  const tags = {};
  for (const [, key, value] of header?.matchAll(/^\s*\*?\s*@(\w+)[ \t]+([^\r\n]+)/gm) || []) {
    if ([...fields, 'type', 'id'].includes(key)) tags[key] = value.trim();
  }
  // 确认前只识别 CommonJS 候选，不执行脚本。已有源和 LX 头优先。
  if (!tags.type && !tags.name && /\bmodule\s*\.\s*exports\s*=/.test(script)) {
    return {type:'musicfree', id:'mf-' + hash.slice(0,16), name:'MusicFree ' + hash.slice(0,8),
      version:'待验证', author:'', description:'确认后在沙箱内验证插件信息和接口', homepage:''};
  }
  tags.type ||= 'lx';
  const lx = tags.type === 'lx';
  if (lx) tags.homepage ??= '';
  if ((!lx && (tags.type !== 'source' || opener !== '*')) ||
      !fields.every(k => (lx && k === 'homepage' && tags[k] === '') || nonempty(tags[k])))
    throw Error(lx ? 'LX 脚本头无效，请检查名称、简介、作者和版本' : '脚本头无效，请检查名称、简介、作者、主页和版本');
  if (lx) tags.id = 'lx-' + hash.slice(0, 16);
  if (!tags.id || !idPattern.test(tags.id) || (tags.type === 'source' && tags.id.startsWith('lx-')))
    throw Error('无效的插件 ID');
  return tags;
}

export function normalizeSources(sources) {
  const valid = {};
  for (const key of ['kw','kg','tx','wy','mg','local']) {
    const item = sources?.[key];
    if (item?.type !== 'music' || !nonempty(item.name) || !Array.isArray(item.actions) ||
        !item.actions.includes('musicUrl') || !Array.isArray(item.qualitys)) continue;
    const qualitys = qualities.filter(q => item.qualitys.includes(q));
    if (qualitys.length) valid[key] = { name: item.name, type: 'music', actions: ['musicUrl'], qualitys };
  }
  if (!Object.keys(valid).length) throw Error('LX 未声明可用音源');
  return valid;
}

export function registry(data) {
  if (!Array.isArray(data) || new Set(data.map(p => p?.id)).size !== data.length ||
    data.some(p => !['name','description','version','id','url','sha256'].every(k => nonempty(p?.[k])) ||
      !idPattern.test(p.id) || !['lx','source','musicfree'].includes(p.type) || !/^[a-f0-9]{64}$/.test(p.sha256) ||
      !/^https?:\/\//i.test(p.url))) throw Error('市场清单格式错误');
  return data;
}

export const download = (url, audio = false) => invoke('source_plugin_download', { url, audio });
export const fetchRegistry = async url => registry(JSON.parse(decoder.decode(await download(url))));
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  b => b.toString(16).padStart(2, '0')).join('');

export async function inspect(bytes, entry) {
  if (!bytes.byteLength || bytes.byteLength > 1048576) throw Error('脚本须在 1 MiB 以内');
  const sha256 = await digest(bytes);
  if (entry && entry.sha256 !== sha256) throw Error('SHA-256 不匹配');
  const script = decoder.decode(bytes);
  const metadata = manifest(script, sha256);
  if (entry?.type === 'musicfree' && metadata.type === 'musicfree') {
    if (entry.id !== metadata.id) throw Error('脚本与市场清单不符');
    for (const key of fields) if (nonempty(entry[key])) metadata[key] = entry[key];
    metadata.market = true;
  }
  if (entry && ['id','type','name','version'].some(k => entry[k] !== metadata[k]))
    throw Error('脚本与市场清单不符');
  return { metadata, script, sha256 };
}

export function installed() {
  try {
    const items = JSON.parse(globalThis.localStorage?.getItem(storageKey) || '[]');
    return items.filter(p => p.metadata?.id && typeof p.script === 'string');
  } catch { return []; }
}
export function storePlugins(items) {
  localStorage.setItem(storageKey, JSON.stringify(items));
}
export const providerId = p => 'plugin:' + p.metadata.id;
export const enabledSources = items => items.filter(p => p.enabled && ['source','musicfree'].includes(p.metadata.type));
export const pluginCaps = { search:true, getPlaylists:true, getPlaylistTracks:true, getLyrics:true, resolvePlayback:true };

export async function execute(plugin, method, input = null) {
  const { metadata, script, sha256 } = plugin;
  if (await digest(new TextEncoder().encode(script)) !== sha256) throw Error('插件校验失败');
  return invoke('source_plugin_run', { metadata, script, method, input });
}
export async function activate(plugin, run = execute) {
  const result = await run(plugin, plugin.metadata.type);
  if (plugin.metadata.type === 'musicfree') {
    const metadata = {...plugin.metadata};
    if (!['platform','version','author'].every(k => nonempty(result?.[k]))) throw Error('MusicFree 元信息无效');
    if (metadata.market && (metadata.name !== result.platform || metadata.version !== result.version))
      throw Error('脚本与市场清单不符');
    Object.assign(metadata, {name:result.platform, version:result.version, author:result.author});
    if (nonempty(result.description)) metadata.description = result.description;
    return {...plugin, metadata, sources:null, enabled:true};
  }
  const sources = plugin.metadata.type === 'lx' ? normalizeSources(result) : null;
  return { ...plugin, sources, enabled: true };
}

function rows(data, tracks = false, musicfree = false) {
  if (!Array.isArray(data) || data.length > 1000) throw Error('列表格式错误');
  return data.map(item => {
    const {id, name, artists, album, duration} = item;
    if (!((musicfree ? typeof id === 'string' && id.length && id.length <= 16384 : nonempty(id)) || Number.isSafeInteger(id)) || !nonempty(name)) throw Error('列表项格式错误');
    if (!tracks) return {id, name};
    if (!Array.isArray(artists) || !artists.every(nonempty) || !Number.isFinite(duration) || duration < 0)
      throw Error('歌曲信息无效');
    return {id, name, artists:artists.map(name => ({name})), album:{name:nonempty(album) ? album : ''}, duration};
  });
}

async function media(url, job) {
  const bytes = job ? await invoke('lx_blob', { url, ...job }) : await download(url, true);
  const prefix = String.fromCharCode(...new Uint8Array(bytes).subarray(0, 12));
  const type = prefix.slice(4, 8) === 'ftyp' ? 'audio/mp4'
    : prefix.startsWith('fLaC') ? 'audio/flac'
    : prefix.startsWith('OggS') ? 'audio/ogg' : 'audio/mpeg';
  return { data: [{ url: new Blob([bytes], {type}) }] };
}

export function sourceProvider(plugin, run = execute, audio = media) {
  const mf = plugin.metadata.type === 'musicfree';
  return {
    search: async query => ({ result: { songs: rows(await run(plugin, 'search', {query}), true, mf) } }),
    getPlaylists: async () => rows(await run(plugin, 'playlist', {}), false, mf),
    getPlaylistTracks: async id => {
      const songs = rows(await run(plugin, 'playlist', {id}), true, mf);
      return {songs, total:songs.length, hasMore:false};
    },
    getLyrics: async id => {
      const lrc = await run(plugin, 'lyrics', {id});
      if (typeof lrc !== 'string') throw Error('歌词格式错误');
      return lrc;
    },
    resolvePlayback: async id => audio(await run(plugin, 'playback-url', {id})),
  };
}

export function lxPayload(source, song, level, supported) {
  const rank = {standard:0,exhigh:1,lossless:2,hires:3}[level] || 0;
  const type = qualities.slice(0, rank + 1).reverse().find(q => supported.includes(q)) || supported[0];
  const musicInfo = {id:song.id, songmid:song.id, name:song.name, mediaMid:song.mediaMid,
    singer:(song.artists || song.ar || []).map(a => a.name).join('、'), albumName:(song.album || song.al)?.name};
  return {source, action:'musicUrl', info:{type,musicInfo}};
}

function failureCategory(cause) {
  const message = typeof cause === 'string' ? cause : cause?.message || '';
  const http = /^HTTP [1-5]\d\d\b/.exec(message);
  if (http) return http[0];
  const type = /^(TypeError|ReferenceError|SyntaxError|RangeError)\b/.exec(message);
  if (type) return type[1];
  if (/超时|timed? ?out/i.test(message)) return '超时';
  if (/^(?:Error: )?(DNS|DoH)/.test(message)) return '域名解析失败';
  if (/音频解码失败|格式不支持/.test(message)) return message;
  if (/重定向/.test(message)) return '重定向失败';
  if (/超过大小限制/.test(message)) return '响应过大';
  if (/拒绝非公网地址/.test(message)) return '地址受限';
  if (/^HTTP:/.test(message)) return '网络错误';
  if (/插件校验失败/.test(message)) return '插件校验失败';
  return cause instanceof TypeError ? 'TypeError' : '未知错误';
}

export async function supplement(id, song, level, original, items = installed(), run = execute, audio = media,
  { background = false, active = () => true, stream = false, valid = active } = {}) {
  const source = {netease:'wy',qqmusic:'tx'}[id];
  const candidates = items.filter(p => source && p.enabled && p.sources?.[source]);
  if (!candidates.length) throw original;

  const session = stream && !background ? streamSession(valid) : null;
  let announce, mount;
  const ready = new Promise(resolve => { announce = resolve; });
  let tail = new Promise(resolve => { mount = resolve; });
  let selected = false;
  let closed = false;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('补链超时')), 60_000);
    session?.signal.addEventListener('abort', () => reject(Object.assign(Error('播放已取消'), { name: 'AbortError' })), { once: true });
  });
  const attempt = async p => {
    let runTimer;
    let stage = 'run';
    let quality = 'unknown';
    try {
      const input = lxPayload(source, song, level, p.sources[source].qualitys);
      if (qualities.includes(input.info.type)) quality = input.info.type;
      const link = run(p, 'musicUrl', input);
      const url = await Promise.race(session ? [link, deadline, new Promise((_, reject) => {
        runTimer = setTimeout(() => reject(Error('取链超时')), 30000);
      })] : [link, deadline]);
      clearTimeout(runTimer);
      // Tauri invoke 无取消接口，竞速结束后不再启动下载。
      if (closed || (!selected && !active())) return;
      if (selected && !valid()) throw Object.assign(Error('播放已取消'), { name: 'AbortError' });
      stage = 'audio';
      if (!session) return await Promise.race([audio(url), deadline]);
      // Each link joins the tail immediately, including links arriving before mount.
      const next = tail.then(async () => {
        if (closed || session.committed) return;
        await session.attempt(url, audio);
      });
      tail = next.catch(() => {});
      if (!selected) {
        selected = true;
        announce({ data: [{ url: session }], lx: session, start(element, attach) {
          session.mount(element, attach);
          mount();
          return completion;
        } });
      }
      return await Promise.race([next, deadline]);
    } catch (cause) {
      if (session && cause?.name === 'AbortError') throw { cause };
      const name = p.metadata?.name;
      const plugin = typeof name === 'string' && /^[\p{L}\p{N} _().·【】+-]{1,64}$/u.test(name) ? name : '未知插件';
      const failure = { plugin, stage, category: failureCategory(cause), quality };
      if (!background) void invoke('log_supplement_failure', failure).catch(() => {});
      throw { failure, cause };
    } finally { clearTimeout(runTimer); }
  };

  async function finish() {
    try {
      // 后台一次只占用一个插件运行槽，前台仍并行竞速。
      if (background) {
        for (const plugin of candidates) {
          if (!active()) break;
          try { return await attempt(plugin); }
          catch (error) { if (error.failure.category === '超时' && error.cause?.message === '补链超时') break; }
        }
        throw Error('预取失败');
      }
      return await Promise.any(candidates.map(attempt));
    } catch (aggregate) {
      if (background) throw aggregate;
      const stopped = aggregate.errors.find(item => item.cause?.name === 'AbortError');
      if (stopped) throw stopped.cause;
      // Promise.any 按输入顺序收集失败，保持汇总和 cause 的顺序。
      const failures = aggregate.errors.map(item => item.failure);
      const lastCause = aggregate.errors.at(-1).cause;
      const summary = failures.map(({plugin, stage, category}) =>
        `${plugin} ${stage === 'run' ? '取链' : '下载'}失败（${category}）`).join('；');
      const error = new Error(summary, { cause: lastCause });
      error.name = 'SupplementError';
      error.failures = failures;
      throw error;
    } finally {
      closed = true;
      clearTimeout(timer);
      if (session && !session.committed) session.cancel();
    }
  }
  const completion = finish();
  return session ? Promise.race([ready, completion]) : completion;
}
