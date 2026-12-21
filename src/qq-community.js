import {invoke} from '@tauri-apps/api/core';
import {capabilities,recommendationCapabilities,unsupported} from './providers.js';
const no=name=>async()=>{throw unsupported(name)};
const qqRecommendationCommands=Object.freeze({daily:'qq_daily_songs',playlists:'qq_recommended_playlists',newsong:'qq_recommended_new_songs'});

const SEARCH_PAGES_PER_BATCH = 5;
const SEARCH_MAX_REQUEST_SIZE = 40;
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_LIMIT = 60;
const searchCache = new Map();
const pendingSearches = new Map();

function loadSearchBatch(query, batchPage, batchSize) {
  const key = JSON.stringify([query, batchPage, batchSize]);
  const cached = searchCache.get(key);
  searchCache.delete(key);
  if (cached && cached.expiresAt > Date.now()) {
    searchCache.set(key, cached);
    return cached.response;
  }

  if (!pendingSearches.has(key)) {
    const pending = invoke('qq_search', {query, page: batchPage, pageSize: batchSize})
      .then(response => {
        if (!Array.isArray(response?.result?.songs)) throw Error('搜索结果数据不完整');
        searchCache.set(key, {response, expiresAt: Date.now() + SEARCH_CACHE_TTL_MS});
        if (searchCache.size > SEARCH_CACHE_LIMIT) {
          searchCache.delete(searchCache.keys().next().value);
        }
        return response;
      })
      .finally(() => pendingSearches.delete(key));
    pendingSearches.set(key, pending);
  }
  return pendingSearches.get(key);
}

function isInvalidBatchError(error) {
  if (error?.code === 'invalid-response') return true;
  return /数据异常|数据不完整/.test(String(error?.message || ''));
}

async function search(query, {page = 1, pageSize = 5} = {}) {
  if (typeof query !== 'string' || !Number.isInteger(page) || page < 1 || page > 1000 ||
      !Number.isInteger(pageSize) || pageSize < 1 || pageSize > SEARCH_MAX_REQUEST_SIZE) {
    return invoke('qq_search', {query, page, pageSize});
  }
  const pagesPerBatch = Math.min(SEARCH_PAGES_PER_BATCH, Math.floor(SEARCH_MAX_REQUEST_SIZE / pageSize));
  const batchPage = Math.floor((page - 1) / pagesPerBatch) + 1;
  const offset = ((page - 1) % pagesPerBatch) * pageSize;
  let response;
  try {
    response = await loadSearchBatch(query, batchPage, pagesPerBatch * pageSize);
  } catch (error) {
    if (pagesPerBatch > 1 && isInvalidBatchError(error)) {
      const fallback = await invoke('qq_search', {query, page, pageSize});
      if (!Array.isArray(fallback?.result?.songs)) throw Error('搜索结果数据不完整');
      return {...fallback, page};
    }
    throw error;
  }
  return {
    ...response,
    page,
    result: {...response.result, songs: response.result.songs.slice(offset, offset + pageSize)},
  };
}

async function getLyrics(id) {
  const mid = String(id);
  try {
    const response = await invoke('qq_web_lyric', { mid, wordTimed: true });
    if (response?.qrcHex) {
      const { decodeQqWords } = await import('./qq-lyrics.js');
      const timedLines = decodeQqWords(response.qrcHex);
      if (timedLines.length) {
        return {
          timedLines,
          ...(response.tlyric ? { tlyric: response.tlyric } : {}),
          ...(response.romalrc ? { romalrc: response.romalrc } : {}),
        };
      }
    } else if (response?.lrc?.lyric) {
      return response;
    }
  } catch (error) {
    if (error?.code && error.code !== 'upstream') throw error;
  }
  return invoke('qq_web_lyric', { mid });
}

export const qq=Object.freeze({capabilities:capabilities.qqmusic,recommendationCapabilities:recommendationCapabilities.qqmusic,
 login:()=>invoke('qq_web_login_open'),logout:()=>invoke('qq_web_logout'),restoreSession:()=>invoke('qq_web_account'),getUserProfile:()=>invoke('qq_web_account'),
 loginComplete:()=>invoke('qq_web_login_complete'),loginCancel:()=>invoke('qq_web_login_cancel'),
 getPrivateFm:({firstPlay=true}={})=>invoke('qq_private_fm',{firstPlay}),
 search,
 searchSuggest:query=>invoke('qq_search_suggest',{query:String(query||'')}),
 getPlaylists:({page=1}={})=>invoke('qq_web_playlists',{page}),getPlaylistTracks:(id,{page=1}={})=>invoke('qq_web_playlist_tracks',{id:String(id),page}),getLyrics,
 resolvePlayback:(id,mediaMid,opts)=>invoke('qq_web_resolve',{mid:String(id),mediaMid:mediaMid||null,...(opts?.level?{level:opts.level}:{})}),getRecommendations:async kind=>{if(!Object.hasOwn(qqRecommendationCommands,kind))throw unsupported('该 QQ 推荐类型');return invoke(qqRecommendationCommands[kind]);},reportListening:no('QQ 收听上报')});
