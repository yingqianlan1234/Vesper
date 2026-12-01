import React, { useLayoutEffect, useMemo, useRef } from 'react';

const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

function glyphs(text) {
  return segmenter ? Array.from(segmenter.segment(text), part => part.segment) : Array.from(text);
}

// Split only the active line. Whitespace and grapheme clusters keep their original text.
export function KaraokeLine({ line, nextAt, audio }) {
  const root = useRef(null);
  const runs = useMemo(() => (line.words || [{ text: line.text, start: line.at }]).map(word => ({
    ...word, glyphs: glyphs(word.text),
  })), [line]);

  useLayoutEffect(() => {
    const player = audio?.current;
    if (!player || !root.current) return;
    const spans = root.current.querySelectorAll('[data-glyph]');
    const painted = new Int16Array(spans.length).fill(-1);
    let frame = 0;
    let waiting = false;
    let previousTime = NaN;
    let previousEnd = NaN;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
    };
    const paint = () => {
      stop();
      if (document.hidden) return;
      const time = player.currentTime;
      const end = nextAt ?? (Number.isFinite(player.duration) && player.duration > line.at
        ? player.duration : line.at + Math.max(2, spans.length * 0.24));
      if (previousTime !== time || previousEnd !== end) {
        let index = 0;
        for (let k = 0; k < runs.length; k++) {
          const run = runs[k];
          const until = run.end ?? runs[k + 1]?.start ?? end;
          const fraction = until > run.start ? (time - run.start) / (until - run.start) : Number(time >= run.start);
          const position = fraction * run.glyphs.length;
          for (let j = 0; j < run.glyphs.length; j++) {
            const amount = Math.max(0, Math.min(1, position - j));
            const fill = motion?.matches ? (amount > 0 ? 100 : 0) : Math.round(amount * 100);
            if (painted[index] !== fill) {
              spans[index].style.setProperty('--fill', fill + '%');
              if ((fill > 0 && fill < 100) !== (painted[index] > 0 && painted[index] < 100)) {
                spans[index].toggleAttribute('data-singing', fill > 0 && fill < 100);
              }
              painted[index] = fill;
            }
            index++;
          }
        }
        previousTime = time;
        previousEnd = end;
      }
      if (!player.paused && !player.ended && !waiting && time < end && window.requestAnimationFrame) {
        frame = window.requestAnimationFrame(paint);
      }
    };
    const resume = () => { waiting = false; paint(); };
    const hold = () => { waiting = true; paint(); };
    const motionChanged = () => { previousTime = NaN; paint(); };
    const events = { playing: resume, waiting: hold, seeking: paint, seeked: paint, timeupdate: paint,
      pause: paint, ended: paint, ratechange: paint, durationchange: paint };
    for (const [event, fn] of Object.entries(events)) player.addEventListener(event, fn);
    document.addEventListener('visibilitychange', paint);
    motion?.addEventListener?.('change', motionChanged);
    paint();
    return () => {
      stop();
      for (const [event, fn] of Object.entries(events)) player.removeEventListener(event, fn);
      document.removeEventListener('visibilitychange', paint);
      motion?.removeEventListener?.('change', motionChanged);
    };
  }, [audio, line, nextAt, runs]);

  const chars = runs.flatMap(run => run.glyphs);
  return (
    <span className="nr-lyric-main nr-karaoke" aria-hidden="true" ref={root}>
      {chars.map((char, i) => (
        <span key={i} data-glyph="" style={{ '--hue': Math.round(187 + 142 * i / Math.max(1, chars.length - 1)) }}>{char}</span>
      ))}
    </span>
  );
}
