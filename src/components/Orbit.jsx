import React, { useLayoutEffect, useRef } from 'react';

function draw(canvas, identity) {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w || !h) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  let state = 2166136261;
  for (const char of identity) state = Math.imul(state ^ char.codePointAt(0), 16777619);
  const sample = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const style = window.getComputedStyle(canvas);
  const color = key => style.getPropertyValue('--cs-' + key).trim();
  for (const key of ['a', 'b']) {
    const x = w * sample(), y = h * sample();
    const cloud = ctx.createRadialGradient(x, y, 0, x, y, .45 * w);
    cloud.addColorStop(0, color(key));
    cloud.addColorStop(1, 'transparent');
    ctx.globalAlpha = .35;
    ctx.fillStyle = cloud;
    ctx.fillRect(0, 0, w, h);
  }
  const dot = (x, y, size) => {
    ctx.beginPath();
    ctx.arc(x, y, size, 0, Math.PI * 2);
    ctx.fill();
  };
  ctx.fillStyle = ctx.strokeStyle = ctx.shadowColor = color('star');
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((sample() - .5) * .8);
  for (let ring = 0; ring < 6; ring++) {
    const x = (.28 + ring * .066) * w, y = (.29 + ring * .063) * h;
    const end = Math.PI * 2 * sample();
    ctx.beginPath();
    ctx.ellipse(0, 0, x, y, 0, end - 3.9, end);
    ctx.globalAlpha = .29;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 15 * ratio;
    dot(x * Math.cos(end), y * Math.sin(end), 3 + .6 * ring);
    ctx.shadowBlur = 0;
  }
  ctx.restore();
  const count = Math.round(950 * w * h / (1440 * 732));
  for (let i = 0; i < count; i++) {
    const u = sample(), v = sample();
    if (Math.abs(u - .5) < .22 && Math.abs(v - .5) < .19) continue;
    ctx.globalAlpha = .24 + .74 * sample();
    const size = .35 + 1.7 * sample() ** 7;
    const x = u * w, y = v * h;
    dot(x, y, size);
    if (size > 1.96) {
      ctx.fillRect(x - 6, y - .4, 12, .8);
      ctx.fillRect(x - .4, y - 6, .8, 12);
    }
  }
}

export function Orbit({ identity, palette }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    let timer;
    const paint = () => draw(canvas, identity);
    paint();
    const theme = new MutationObserver(paint);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-tone'] });
    const resize = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(canvas.clientWidth * dpr) ||
            canvas.height !== Math.round(canvas.clientHeight * dpr)) paint();
      }, 100);
    });
    resize.observe(canvas);
    return () => {
      clearTimeout(timer);
      resize.disconnect();
      theme.disconnect();
      canvas.width = canvas.height = 0;
    };
  }, [identity, palette]);
  return <canvas ref={ref} aria-hidden="true" />;
}
