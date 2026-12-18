// 一次性离屏封面取色。只读像素，不常驻、不轮询。
// 结果写入根节点 CSS 变量 --lw-a / --lw-on，不进 React state。
const CACHE = new Map(); // url -> {a, on, monochrome, lyric} | 'fail'
export const fallbackHues = Object.freeze([266, 72]);
const hues = new Map();
const pending = new Map();
const TIMEOUT_MS = 4000;

const srgbToLinear = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linearToSrgb = c => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);

function linearToOklab(r, g, b) {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(l), m_ = Math.cbrt(m), s_ = Math.cbrt(s);
  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}

function oklabToLinear(L, a, b) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function toHex(L, a, b) {
  const rgb = oklabToLinear(L, a, b).map(v => clamp(linearToSrgb(clamp(v, 0, 1)), 0, 1));
  return '#' + rgb.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

// 相对亮度决定主色块上的文字色
function onColorFor(hex) {
  const r = srgbToLinear(parseInt(hex.slice(1, 3), 16) / 255);
  const g = srgbToLinear(parseInt(hex.slice(3, 5), 16) / 255);
  const b = srgbToLinear(parseInt(hex.slice(5, 7), 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.36 ? '#101214' : '#FFFFFF';
}

// 量化直方图取主色。分两级亮度门槛：
// 先排除暗部（深色背景往往颜色均匀、更容易在桶数量上压过渐变主体），
// 若严格门槛下没有候选，再放宽，避免整张暗色封面被判为无主色。
function histogram(data, minLuma) {
  const buckets = new Map();
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2], al = data[i + 3];
    if (al < 128) continue;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma < minLuma) continue;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mn > 245) continue;           // 近白
    if (mx - mn < 12) continue;       // 灰度
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const e = buckets.get(key);
    if (e) { e.n++; e.r += r; e.g += g; e.b += b; }
    else buckets.set(key, { n: 1, r, g, b });
  }
  let best = null;
  for (const e of buckets.values()) if (!best || e.n > best.n) best = e;
  return best ? { best, buckets } : null;
}

function bucketLab({ n, r, g, b }) {
  const rgb = [r, g, b].map(sum => srgbToLinear(Math.round(sum / n) / 255));
  return linearToOklab(...rgb);
}

// Group nearby tones in the existing histogram, not in a second image pass.
// A tiny colored logo on a monochrome cover shouldn't tint a whole line.
function lyricPalette(buckets, total, hue, chroma) {
  const bands = new Map();
  let colored = 0;
  for (const bucket of buckets.values()) {
    const [, a, b] = bucketLab(bucket);
    if (Math.hypot(a, b) < .045) continue;
    colored += bucket.n;
    const delta = (Math.atan2(b, a) * 180 / Math.PI - hue + 540) % 360 - 180;
    if (Math.abs(delta) < 26) continue;
    const key = Math.round(delta / 15);
    const band = bands.get(key) || { count: 0, sum: 0 };
    band.count += bucket.n;
    band.sum += delta * bucket.n;
    bands.set(key, band);
  }
  if (colored < total * .08 || chroma < .045) return null;
  let second = null;
  for (const band of bands.values()) {
    if (band.count >= colored * .08 && (!second || band.count > second.count)) second = band;
  }
  // Start at the original hue. Single-color art drifts toward a related
  // neighbor; complementary colors stay on a bounded arc.
  const origin = (Math.round(hue) + 360) % 360;
  const neighbor = origin <= 105 || origin >= 345 ? -48 : 48;
  const span = second ? clamp(Math.round(second.sum / second.count), -122, 122) : neighbor;
  return { origin, span, chroma: clamp(chroma, .075, .13) };
}

export function lyricPaletteStyle(accent) {
  const palette = accent?.lyric;
  return {
    // Missing, monochrome or weak artwork keeps the original prism.
    '--lyric-origin': palette?.origin ?? 188,
    '--lyric-span': palette?.span ?? 168,
    '--lyric-chroma': palette?.chroma ?? .13,
    '--lyric-line-span': palette?.span ?? 101,
    '--lyric-line-strength': palette ? '78%' : '45%',
  };
}

export function accentFromPixels(data) {
  const histogramData = histogram(data, 55) || histogram(data, 25);
  if (!histogramData) return null;
  const { best, buckets } = histogramData;
  const [L, a, b] = bucketLab(best);
  const C = Math.hypot(a, b);
  // 黑白封面：低饱和 -> 用 --lw-ink 的 70%，并关闭彩色光晕
  if (C < 0.04) return { a: 'color-mix(in srgb, var(--lw-ink) 70%, transparent)', on: '#101214', monochrome: true };
  const L2 = clamp(L, 0.62, 0.78);
  const C2 = clamp(C, 0.08, 0.20);
  const scale = C === 0 ? 0 : C2 / C;
  const hex = toHex(L2, a * scale, b * scale);
  const hue = Math.atan2(b, a) * 180 / Math.PI;
  const lyric = lyricPalette(buckets, data.length / 4, hue, C);
  return { a: hex, on: onColorFor(hex), monochrome: false, lyric };
}

export function cachedAccent(url) {
  return CACHE.get(url) || null;
}

export function stageHues(data) {
  const colors = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const [, a, b] = linearToOklab(...[0, 1, 2].map(k => srgbToLinear(data[i + k] / 255)));
    const c = Math.hypot(a, b);
    if (c > .024) colors.push({ c, angle: Math.atan2(b, a) });
  }
  colors.sort((a, b) => b.c - a.c);
  if (!colors.length || colors[0].c < .025) return fallbackHues;
  const first = colors[0].angle;
  const second = colors.find(color => Math.cos(color.angle - first) < .4);
  const degrees = first * 180 / Math.PI;
  return [degrees, second ? second.angle * 180 / Math.PI : degrees + 86];
}

export async function extractStagePalette(url, signal) {
  if (!url) return fallbackHues;
  await extractAccent(url, signal);
  return hues.get(url) || fallbackHues;
}

// 单次离屏取色；失败/超时返回 null，由调用方回退到哈希策展色。
export function extractAccent(url, signal) {
  const hit = CACHE.get(url);
  if (hit) return Promise.resolve(hit === 'fail' ? null : hit);
  // 同一 URL 由主题和舞台共享，最后一个使用者离开才取消。
  let job = pending.get(url);
  if (!job) {
    job = { users: 0 };
    pending.set(url, job);
    job.promise = readCover(url, job);
  }
  job.users++;
  if (signal) {
    const release = () => {
      if (--job.users === 0) job.cancel();
    };
    if (signal.aborted) release();
    else signal.addEventListener('abort', release, { once: true });
    return job.promise.finally(() => signal.removeEventListener('abort', release));
  }
  return job.promise;
}

function readCover(url, job) {
  return new Promise(resolve => {
    let settled = false;
    let img;
    const finish = (v, cancelled = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pending.delete(url);
      if (img) img.onload = img.onerror = null;
      if (cancelled) return resolve(null);
      if (v) CACHE.set(url, v); else CACHE.set(url, 'fail');
      resolve(v);
    };
    job.cancel = () => finish(null, true);
    const timer = setTimeout(() => finish(null), TIMEOUT_MS);
    try {
      img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        if (settled) return;
        try {
          const size = 64;
          const canvas = document.createElement('canvas');
          canvas.width = size; canvas.height = size;
          const ctx = canvas.getContext('2d', { willReadFrequently: false });
          if (!ctx) return finish(null);
          ctx.drawImage(img, 0, 0, size, size);
          const { data } = ctx.getImageData(0, 0, size, size);
          hues.set(url, stageHues(data));
          finish(accentFromPixels(data));
        } catch {
          finish(null); // 跨域污染等
        }
      };
      img.onerror = () => finish(null);
      img.src = url;
    } catch {
      finish(null);
    }
  });
}
