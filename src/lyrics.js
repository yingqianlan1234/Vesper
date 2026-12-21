// Last cue at or before the media clock; -1 during the intro.
export function lyricIndexAt(list, position) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (list[mid].at <= position) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function parseFractionSeconds(sep, frac) {
  if (!frac) return 0;
  if (sep === ':') {
    const scale = frac.length >= 3 ? 10 ** frac.length : 100;
    return Number(frac) / scale;
  }
  return Number(`0.${frac}`);
}

// Enhanced LRC uses absolute <mm:ss.xx> word starts, sometimes ending with an empty tag.
function enhancedLine(text, at, offset) {
  const pattern = /<(\d+):(\d{1,2})(?:([.:])(\d+))?>/g;
  const tags = [...text.matchAll(pattern)];
  if (!tags.length) return { at, text };
  const words = [];
  let start = at;
  let from = 0;
  for (const tag of tags) {
    const time = Math.max(at, Number(tag[1]) * 60 + Number(tag[2]) + parseFractionSeconds(tag[3], tag[4]) - offset);
    const part = text.slice(from, tag.index);
    if (part) words.push({ text: part, start, end: Math.max(start, time) });
    start = Math.max(start, time);
    from = tag.index + tag[0].length;
  }
  if (from < text.length) words.push({ text: text.slice(from), start });
  return { at, text: words.map(word => word.text).join(''), words };
}

export function parseYrc(value) {
  if (typeof value !== 'string') return [];
  const lines = [];
  for (const raw of value.split(/\r?\n/)) {
    const header = /^\[(\d+),(\d+)\]/.exec(raw);
    if (!header) continue;
    const tags = [...raw.matchAll(/\((\d+),(\d+),-?\d+\)/g)];
    const words = tags.map((tag, i) => ({
      start: Number(tag[1]) / 1000,
      end: (Number(tag[1]) + Number(tag[2])) / 1000,
      text: raw.slice(tag.index + tag[0].length, tags[i + 1]?.index),
    })).filter(word => word.text);
    if (words.length) lines.push({ at: Number(header[1]) / 1000, text: words.map(word => word.text).join(''), words });
  }
  return lines.sort((a, b) => a.at - b.at);
}

export function parseLrc(value) {
  if (typeof value !== 'string') return [];
  const rows = value.split(/\r?\n/);
  let offsetSeconds = 0;
  for (const raw of rows) {
    const offsetMatch = raw.match(/^\s*\[offset\s*:\s*([+-]?\d+)\s*\]\s*$/i);
    if (offsetMatch) {
      const ms = Number(offsetMatch[1]);
      if (Number.isFinite(ms)) offsetSeconds = ms / 1000;
    }
  }
  const tagPattern = /\[(\d+):(\d{1,2})(?:([.:])(\d+))?\]/g;
  const lines = [];
  for (const raw of rows) {
    const stamps = [...raw.matchAll(tagPattern)];
    if (!stamps.length) continue;
    const text = raw.replace(tagPattern, '').trim();
    if (!text) continue;
    const times = stamps.map(stamp =>
      Number(stamp[1]) * 60 + Number(stamp[2]) + parseFractionSeconds(stamp[3], stamp[4])
    ).filter(Number.isFinite);
    for (const time of times) {
      const at = Math.max(0, time - offsetSeconds);
      // Repeated choruses can share both their text and their first set of inline timestamps.
      const wordOffset = offsetSeconds - (time - times[0]);
      const line = enhancedLine(text, at, wordOffset);
      if (line.text) lines.push(line);
    }
  }
  return lines.sort((a, b) => a.at - b.at);
}

// 只合并时间戳相近的伴随歌词（译文或罗马音），未匹配的原行保持不变。
function mergeTrack(lines, extra, field) {
  if (!Array.isArray(lines) || !Array.isArray(extra) || !extra.length) return lines;
  let j = 0;
  return lines.map(line => {
    while (j + 1 < extra.length && extra[j + 1].at <= line.at) j++;
    const choices = [extra[j], extra[j + 1]].filter(Boolean);
    const best = choices.reduce(
      (a, b) => (!a || Math.abs(b.at - line.at) < Math.abs(a.at - line.at) ? b : a),
      null
    );
    return best && Math.abs(best.at - line.at) <= 0.15 && best.text !== line.text
      ? { ...line, [field]: best.text }
      : line;
  });
}

export function mergeTranslation(lines, translations) {
  return mergeTrack(lines, translations, 'translation');
}

export function mergeRomaji(lines, romaji) {
  return mergeTrack(lines, romaji, 'romaji');
}

export function parseSongLyrics(data) {
  if (data?.timedLines?.length) {
    // 逐字歌词（如 QQ 的 QRC）也要和普通 LRC 一样合并译文/罗马音，字段与网易云共用。
    const withTranslation = data?.tlyric?.lyric
      ? mergeTranslation(data.timedLines, parseLrc(data.tlyric.lyric))
      : data.timedLines;
    return data?.romalrc?.lyric
      ? mergeRomaji(withTranslation, parseLrc(data.romalrc.lyric))
      : withTranslation;
  }
  if (typeof data === 'string') return parseLrc(data);
  const timed = parseYrc(data?.yrc?.lyric);
  const base = timed.length ? timed : parseLrc(data?.lrc?.lyric);
  const translation = (timed.length && data?.ytlrc?.lyric) || data?.tlyric?.lyric;
  const romaji = (timed.length && data?.yromalrc?.lyric) || data?.romalrc?.lyric;
  return mergeRomaji(mergeTranslation(base, parseLrc(translation)), parseLrc(romaji));
}

// Use the same parsed cues as the stage, never the provider's raw timed lyrics.
export function plainLyricText(lines, { withTranslation = false } = {}) {
  const rows = [];
  for (const { text, translation } of lines) {
    if (typeof text !== 'string' || !text.trim()) continue;
    rows.push(text);
    if (withTranslation && typeof translation === 'string' && translation.trim() && translation !== text) {
      rows.push(translation);
    }
  }
  return rows.join('\n').replace(/\r\n?/g, '\n');
}
