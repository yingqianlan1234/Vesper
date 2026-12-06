export const SUGGEST_DEBOUNCE_MS = 220;
export const SUGGEST_CACHE_TTL_MS = 30000;
export const SUGGEST_CACHE_LIMIT = 50;
export const SUGGEST_MAX_ITEMS = 8;

const ALLOWED_KINDS = new Set(['song', 'artist', 'album', 'playlist', 'history']);

export function normalizeSuggestItems(payload, limit = SUGGEST_MAX_ITEMS) {
  const list = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const text = String(raw.text || '').trim();
    const query = String(raw.query || text).trim();
    if (!text || !query) continue;
    const dedupeKey = query.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const kind = ALLOWED_KINDS.has(raw.kind) ? raw.kind : 'song';
    const sub = String(raw.sub || '').trim();
    out.push({ kind, text, sub, query });
    if (out.length >= limit) break;
  }
  return out;
}

export function buildLocalSuggestions(tracks, query, limit = SUGGEST_MAX_ITEMS) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !Array.isArray(tracks) || !tracks.length) return [];

  const exactMatches = [];
  const otherMatches = [];
  const seen = new Set();

  const pushCandidate = (kind, text, sub, searchTerm, score) => {
    const cleanText = String(text || '').trim();
    const cleanQuery = String(searchTerm || cleanText).trim();
    if (!cleanText || !cleanQuery) return;
    const key = cleanQuery.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const entry = { kind, text: cleanText, sub: String(sub || '').trim(), query: cleanQuery };
    if (score === 0) exactMatches.push(entry);
    else otherMatches.push(entry);
  };

  for (const track of tracks) {
    if (!track || typeof track !== 'object') continue;
    const name = String(track.name || '').trim();
    const artistNames = Array.isArray(track.artists)
      ? track.artists.map(a => String(a?.name || '').trim()).filter(Boolean)
      : [];
    const artistText = artistNames.join(' / ');
    const albumName = String(track.album?.name || '').trim();

    const nameLower = name.toLowerCase();
    if (nameLower.includes(q)) {
      pushCandidate(
        'song',
        name,
        artistText || albumName || '本地歌曲',
        name,
        nameLower.startsWith(q) ? 0 : 1
      );
    }
    for (const aName of artistNames) {
      const aLower = aName.toLowerCase();
      if (aLower.includes(q)) {
        pushCandidate('artist', aName, '本地歌手', aName, aLower.startsWith(q) ? 0 : 1);
      }
    }
    if (albumName && albumName.toLowerCase().includes(q)) {
      pushCandidate(
        'album',
        albumName,
        artistText || '本地专辑',
        albumName,
        albumName.toLowerCase().startsWith(q) ? 0 : 1
      );
    }
    if (exactMatches.length + otherMatches.length >= limit * 2) break;
  }

  return [...exactMatches, ...otherMatches].slice(0, limit);
}

export function splitHighlightParts(text, query) {
  const source = String(text || '');
  const q = String(query || '').trim();
  if (!source || !q) return source ? [{ text: source, hit: false }] : [];
  const lower = source.toLowerCase();
  const needle = q.toLowerCase();
  const parts = [];
  let cursor = 0;
  while (cursor < source.length) {
    const idx = lower.indexOf(needle, cursor);
    if (idx < 0) {
      parts.push({ text: source.slice(cursor), hit: false });
      break;
    }
    if (idx > cursor) {
      parts.push({ text: source.slice(cursor, idx), hit: false });
    }
    parts.push({ text: source.slice(idx, idx + needle.length), hit: true });
    cursor = idx + needle.length;
  }
  return parts;
}

export function createSuggestCache(ttlMs = SUGGEST_CACHE_TTL_MS, limit = SUGGEST_CACHE_LIMIT) {
  const store = new Map();
  return {
    get(key, now = Date.now()) {
      if (!store.has(key)) return null;
      const entry = store.get(key);
      store.delete(key);
      if (!entry || entry.expiresAt <= now) return null;
      store.set(key, entry);
      return entry.items;
    },
    set(key, items, now = Date.now()) {
      store.delete(key);
      store.set(key, { items, expiresAt: now + ttlMs });
      if (store.size > limit) {
        store.delete(store.keys().next().value);
      }
    },
    clear() {
      store.clear();
    },
  };
}
