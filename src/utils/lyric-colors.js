const rgb = (value, fallback) =>
  Number.isInteger(value) && value >= 0 && value <= 0xffffff ? value : fallback;

export const normalizeLyricColors = colors => ({
  gradient: colors?.gradient === true,
  solid: rgb(colors?.solid, 0xf0f4fa),
  top: rgb(colors?.top, 0xf0f4fa),
  bottom: rgb(colors?.bottom, 0x73b3e6),
});
