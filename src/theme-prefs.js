export const THEME_PREFS_STORAGE_KEY = 'vesper.themePrefs.v1';

export const THEME_PRESETS = Object.freeze([
  {
    id: 'obsidian',
    name: '深空黑曜',
    tagline: '纯黑底与冰青光边，锐角悬浮玻璃',
    tone: 'dark',
    swatches: ['#000000', '#121620', '#78E7FB', '#6582EC'],
  },
  {
    id: 'warm',
    name: '暖炭玄岩',
    tagline: '炭灰纸面，直角细线与宋体标题',
    tone: 'dark',
    swatches: ['#100F0E', '#1B1816', '#F2BAC9', '#B996AE'],
  },
  {
    id: 'night-radio',
    name: '深夜雨窗',
    tagline: '墨蓝雨窗，水汽光斑与柔边玻璃',
    tone: 'dark',
    swatches: ['#0E1624', '#142033', '#A3D9FF', '#5A9CEC'],
  },
  {
    id: 'crystal',
    name: '白昼冷晶',
    tagline: '冷白与冰蓝，通透留白和轻投影',
    tone: 'light',
    swatches: ['#F6FAFB', '#FFFFFF', '#075F9E', '#539FDF'],
  },
  {
    id: 'starlight-blue',
    name: '星夜蓝调',
    tagline: '深蓝星点，紫色光晕与星轨进度条',
    tone: 'dark',
    swatches: ['#080E22', '#121726', '#86A8FF', '#9C86FC'],
  },
  {
    id: 'sakura-mist',
    name: '樱雾初晴',
    tagline: '淡樱雾面，饱满圆角和轻盈柔影',
    tone: 'light',
    swatches: ['#FAF3F5', '#FFFCFD', '#AE3858', '#DC6D97'],
  },
  {
    id: 'plum-velvet',
    name: '梅绒暮幕',
    tagline: '酒红绒面，暗金细线与宋体标题',
    tone: 'dark',
    swatches: ['#210912', '#391321', '#F1CA87', '#CF7EAC'],
  },
  {
    id: 'celadon',
    name: '青瓷汀影',
    tagline: '青釉水影，细腻描边与圆弧封面',
    tone: 'light',
    swatches: ['#EAF3EF', '#FAFEFC', '#086477', '#4F9C8E'],
  },
]);

export const AMBIENT_LEVELS = Object.freeze([
  { id: 'off', label: '关闭', multiplier: 0 },
  { id: 'soft', label: '柔和', multiplier: 0.55 },
  { id: 'standard', label: '标准', multiplier: 1 },
  { id: 'rich', label: '浓郁', multiplier: 1.35 },
]);

export const DEFAULT_THEME_PREFS = Object.freeze({
  theme: 'obsidian',
  ambient: 'standard',
});

const VALID_THEME_IDS = new Set(THEME_PRESETS.map(item => item.id));
const THEME_TONE_MAP = new Map(THEME_PRESETS.map(item => [item.id, item.tone]));
const AMBIENT_MULTIPLIER_MAP = new Map(AMBIENT_LEVELS.map(item => [item.id, item.multiplier]));

export function getThemeTone(themeId) {
  return THEME_TONE_MAP.get(themeId) || 'dark';
}

export function normalizeThemePrefs(input) {
  const theme = typeof input?.theme === 'string' && VALID_THEME_IDS.has(input.theme)
    ? input.theme
    : DEFAULT_THEME_PREFS.theme;
  const ambient = typeof input?.ambient === 'string' && AMBIENT_MULTIPLIER_MAP.has(input.ambient)
    ? input.ambient
    : DEFAULT_THEME_PREFS.ambient;
  return { theme, ambient };
}

export function getAmbientMultiplier(ambientId) {
  return AMBIENT_MULTIPLIER_MAP.has(ambientId)
    ? AMBIENT_MULTIPLIER_MAP.get(ambientId)
    : AMBIENT_MULTIPLIER_MAP.get(DEFAULT_THEME_PREFS.ambient);
}

export function loadThemePrefs(storage = globalThis?.localStorage) {
  try {
    const raw = storage?.getItem?.(THEME_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_THEME_PREFS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_THEME_PREFS };
    return normalizeThemePrefs(parsed);
  } catch {
    return { ...DEFAULT_THEME_PREFS };
  }
}

export function saveThemePrefs(prefs, storage = globalThis?.localStorage) {
  const normalized = normalizeThemePrefs(prefs);
  try {
    storage?.setItem?.(THEME_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {}
  return normalized;
}

export function applyThemePrefsToDocument(prefs, doc = globalThis?.document) {
  const normalized = normalizeThemePrefs(prefs);
  const tone = getThemeTone(normalized.theme);
  const root = doc?.documentElement;
  if (!root) return normalized;
  if (root.dataset) {
    root.dataset.theme = normalized.theme;
    root.dataset.tone = tone;
    root.dataset.ambient = normalized.ambient;
  } else {
    root.setAttribute?.('data-theme', normalized.theme);
    root.setAttribute?.('data-tone', tone);
    root.setAttribute?.('data-ambient', normalized.ambient);
  }
  root.style?.setProperty?.('--nr-ambient-mul', String(getAmbientMultiplier(normalized.ambient)));
  return normalized;
}
