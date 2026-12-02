import { decryptQrc } from 'qrc-decoder';

const entities = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };

export function decodeQqWords(hex) {
  if (typeof hex !== 'string' || !hex.length || hex.length % 16 || !/^[a-f\d]+$/i.test(hex)) return [];
  const xml = decryptQrc(hex);
  // An XML attribute reader normalizes newlines; QRC uses them to delimit lyric rows.
  const attribute = /\bLyricContent="([\s\S]*?)"\s*\/>/.exec(xml);
  if (!attribute) return [];
  const body = attribute[1].replace(/&(amp|apos|quot|lt|gt|#\d+|#x[\da-f]+);/gi, (entity, key) => {
    if (key[0] !== '#') return entities[key] ?? entity;
    const cp = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : entity;
  });
  const offset = Number(/^\[offset:([+-]?\d+)\]/im.exec(body)?.[1] || 0);
  const title = /^\[ti:(.*)\]/im.exec(body)?.[1]?.trim();
  const lines = [];
  for (const raw of body.split(/\r?\n/)) {
    const header = /^\[(\d+),\d+\]/.exec(raw);
    if (!header) continue;
    const words = [];
    let from = header[0].length;
    for (const tag of raw.matchAll(/\((\d+),(\d+)\)/g)) {
      const text = raw.slice(from, tag.index);
      const startMs = Number(tag[1]) - offset;
      if (text) words.push({ text, start: Math.max(0, startMs / 1000), end: Math.max(0, (startMs + Number(tag[2])) / 1000) });
      from = tag.index + tag[0].length;
    }
    if (!words.length || raw.slice(from).trim()) continue;
    const text = words.map(word => word.text).join('');
    const credit = (title && text.startsWith(title + ' - ')) ||
      /^(?:written by|lyrics by|composed by|作词|作曲|编曲|词|曲)\s*[:：]/i.test(text.trimStart());
    const at = Math.max(0, (Number(header[1]) - offset) / 1000);
    lines.push(credit ? { at, text } : { at, text, words });
  }
  return lines.sort((a, b) => a.at - b.at);
}
