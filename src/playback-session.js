import { supplement } from './source-plugins.js';

export async function resolveOnline(id, song, level, resolve, options = {}, lx = supplement) {
  const { valid = () => true } = options;
  let finished = false;
  const active = () => !finished && valid();
  const official = async () => {
    const result = await resolve();
    const item = result?.data?.[0];
    if (!item?.url || (item.code != null && item.code !== 200) || (result.code != null && result.code !== 200))
      throw Error('未获取到播放资源，请稍后重试');
    return result;
  };
  const fallback = original => lx(id, song, level, original, undefined, undefined, undefined,
    { background: options.background, active, valid, stream: options.stream });
  const paid = id === 'qqmusic' ? song.vip === true : [1, 4].includes(song.fee ?? song.privilege?.fee);
  try {
    if (paid) {
      try {
        return await Promise.any([official(), fallback(null)]);
      } catch (error) {
        const [original, extra] = error.errors;
        throw combined(original, extra);
      }
    }
    try {
      return await official();
    } catch (original) {
      if (!active()) throw original;
      try { return await fallback(original); }
      catch (extra) { throw combined(original, extra); }
    }
  } finally {
    finished = true;
  }
}

function combined(original, extra) {
  if (extra?.name !== 'SupplementError') return original;
  extra.message = '官方取链失败（' + (original?.message || (typeof original === 'string' && original) || '未知错误') +
    '）；' + extra.message;
  extra.original = original;
  return extra;
}

export function playbackSession() {
  const cache = new Map();
  let busy = false;
  return {
    forget(key) { cache.delete(key); },
    async get(key, load, valid, { refresh, provider, background } = {}) {
      const now = Date.now();
      for (const [k, entry] of cache) if (entry.until <= now) cache.delete(k);
      if (refresh) cache.delete(key);
      const hit = cache.get(key);
      if (hit) {
        // 网易云同步许可只能启动一次，预取交给前台后不可重用。
        if (!background && hit.value.data[0].listeningPermit) cache.delete(key);
        return hit.value;
      }
      // QQ 宿主只有一个 candidate 槽。新请求可能替换旧句柄，Blob 不依赖该槽。
      if (provider === 'qqmusic') {
        for (const [k, entry] of cache) if (entry.qqHandle) cache.delete(k);
      }
      const value = await load();
      if (valid() && !value.lx) {
        const item = value.data[0];
        const bytes = item.url instanceof Blob ? item.url.size : 0;
        const ttl = Math.min(300000, Number(item.expi ?? 300) * 1000);
        if (!item.freeTrialInfo && (background || !item.listeningPermit) && ttl > 0 && bytes <= 64 * 1024 ** 2) {
          cache.set(key, { value, until: Date.now() + ttl, bytes, qqHandle: provider === 'qqmusic' && !(item.url instanceof Blob) });
          let size = Array.from(cache.values()).reduce((n, entry) => n + entry.bytes, 0);
          while (cache.size > 64 || size > 64 * 1024 ** 2) {
            const oldest = cache.keys().next().value;
            size -= cache.get(oldest).bytes;
            cache.delete(oldest);
          }
        }
      }
      return value;
    },
    async prefetch(queue, load) {
      const next = queue?.index >= 0 && queue.tracks[queue.index + 1];
      if (!next || busy || !['netease', 'qqmusic'].includes(next.provider)) return;
      busy = true;
      try { await load(next); } catch { /* 后台失败不影响当前播放 */ }
      finally { busy = false; }
    },
  };
}
