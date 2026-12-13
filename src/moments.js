import { hydrateCustomTrack, sanitizeCustomTrack } from './custom-playlists.js';

const KEY = 'vesper.moments.v1';
const MAX = 200;
const ownerOf = (provider, id) => provider === 'local' ? 'local' : String(id ?? 'guest');
const plainText = text => typeof text === 'string' &&
  !/(:\/\/|^data:|^blob:|[a-z]:[\\/]|^\/|(?:cookie|token|authorization)\s*[:=])/i.test(text);

// Pin only a catalog identity and a few display fields. Never serialize the source
// song, its lyric line, signed artwork/media URLs, local path or queue.
export function momentFor(song, seconds, note = '') {
  const source = sanitizeCustomTrack(song);
  if (!source || !Number.isFinite(seconds) || !plainText(note) || note.length > 80) return null;
  const { provider, id, name, artists, duration, mediaMid, isCloud } = source;
  if (provider === 'local' && !/^[a-z0-9_-]+$/i.test(id)) return null;
  const owner = ownerOf(provider, song.accountId);
  if (provider !== 'local' && !/^(guest|\d{1,32})$/.test(owner)) return null;
  const atMs = Math.round(seconds * 1000);
  if (atMs < 0 || atMs >= (duration || 86400000)) return null;
  const track = {
    provider, id, name: plainText(name) ? name : '未命名歌曲',
    artists: artists.filter(plainText).slice(0, 5), duration, mediaMid, isCloud,
  };
  return { track, owner, atMs, note: note.trim() };
}

export const momentKey = ({ owner, track, atMs }) =>
  [track.provider, owner, track.id, track.mediaMid || '', atMs].join(':');

export function belongsToWorkspace(pin, workspaces) {
  const w = workspaces[pin.track.provider];
  return w && !w.identityUnknown && pin.owner === ownerOf(pin.track.provider, w.profile?.userId);
}

export function readMoments() {
  try {
    const data = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(data) || data.length > MAX) return null;
    const rows = data.map(({ track, atMs, owner, note }) =>
      Number.isSafeInteger(atMs) && owner && momentFor({ ...track, accountId: owner }, atMs / 1000, note));
    return rows.every(Boolean) ? rows : null;
  } catch {
    return null;
  }
}

export function writeMoments(pin, remove = false) {
  const previous = readMoments();
  if (!previous) throw Error('读取片刻失败，未覆盖本机数据');
  const rows = previous.filter(row => momentKey(row) !== momentKey(pin));
  if (!remove) rows.unshift(pin);
  if (rows.length > MAX) throw Error('已保存 200 个片刻，请先删除一些再试');
  try {
    window.localStorage.setItem(KEY, JSON.stringify(rows));
  } catch {
    throw Error('本机存储不可用，未保存改动');
  }
  return rows;
}

export function momentTarget(pin, workspaces, currentQueue) {
  if (!belongsToWorkspace(pin, workspaces)) return null;
  const track = hydrateCustomTrack(pin.track, workspaces);
  const matches = item => item?.provider === track.provider && item.id === track.id &&
    (item.mediaMid || null) === (track.mediaMid || null) &&
    (currentQueue?.type === 'custom' || item.accountId === track.accountId);
  const index = currentQueue?.tracks?.findIndex(matches) ?? -1;
  // Reuse the original queue only when the identical recording is still in it.
  const queue = index < 0
    ? { provider: track.provider, accountId: track.accountId, source: 'unknown', tracks: [track], index: 0 }
    : { ...currentQueue, index };
  const song = index < 0 || currentQueue.type === 'custom' ? track : queue.tracks[index];
  return { song, queue, startAt: Math.max(0, pin.atMs / 1000 - 2) };
}
