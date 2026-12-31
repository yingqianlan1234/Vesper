import React, { useLayoutEffect, useRef } from 'react';

const covered = 'inset(0 100% 0 0)';
const revealed = 'inset(0 0% 0 0)';
// Read the cover's palette through inherited CSS variables so late image
// decoding doesn't recreate the audio-clock animations or their listeners.
const spectrumHue = progress => `calc(var(--lyric-origin, 188) + var(--lyric-span, 168) * ${progress})`;

// Each overlay uses the boundaries of one sung syllable or word from the source.
// Only currently sung tokens change on each video frame; the audio clock owns their progress.
export function KaraokeLine({ line, audio }) {
  const root = useRef(null);

  useLayoutEffect(() => {
    const media = audio.current;
    if (!media || !root.current) return;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const prismGlint = typeof window.CSS?.registerProperty === 'function';
    root.current.toggleAttribute('data-prism-glint', prismGlint);
    const tracks = Array.from(root.current.querySelectorAll('.nr-sung-fill'), (element, i) => {
      const { start, end = start } = line.words[i];
      // A paused Web Animation lets WebKit reveal an already drawn layer.
      // Its timeline is sampled explicitly: media "playing" can precede audible playback.
      const animation = element.animate?.([
        { clipPath: covered, '--lyric-glint-position': '0%' },
        { clipPath: revealed, '--lyric-glint-position': '100%' },
      ], {
        duration: 1000, fill: 'both',
      });
      animation?.pause();
      return { element, animation, start, end, fraction: -1 };
    }).sort((a, b) => a.start - b.start);

    const singing = new Set();
    let next = 0;
    let previousTime = -Infinity;
    let frame = 0;
    let waiting = false;
    let focused = document.hasFocus();
    const reveal = (track, fraction) => {
      if (track.fraction === fraction) return;
      const wasSinging = track.fraction > 0 && track.fraction < 1;
      const isSinging = fraction > 0 && fraction < 1;
      if (wasSinging !== isSinging) track.element.toggleAttribute('data-singing', isSinging);
      track.fraction = fraction;
      if (track.animation) track.animation.currentTime = fraction * 1000;
      else {
        track.element.style.clipPath = 'inset(0 ' + ((1 - fraction) * 100) + '% 0 0)';
        if (prismGlint) track.element.style.setProperty('--lyric-glint-position', (fraction * 100) + '%');
      }
    };
    const reset = () => {
      next = 0;
      singing.clear();
      tracks.forEach(track => reveal(track, 0));
    };
    const sample = () => {
      frame = 0;
      if (document.visibilityState === 'hidden') return;
      const time = media.currentTime;
      if (time < previousTime) reset();
      previousTime = time;
      while (next < tracks.length && tracks[next].start <= time) singing.add(tracks[next++]);
      for (const track of singing) {
        if (time >= track.end || motion?.matches) {
          reveal(track, 1);
          singing.delete(track);
        } else {
          reveal(track, (time - track.start) / (track.end - track.start));
        }
      }
      if (focused && (singing.size || next < tracks.length) && !media.paused && !media.seeking &&
          !media.ended && !waiting && !document.hidden && window.requestAnimationFrame) {
        frame = window.requestAnimationFrame(sample);
      }
    };
    const sync = () => {
      if (frame) window.cancelAnimationFrame(frame);
      sample();
    };
    // Unfocused but still visible: update on media events, without a frame loop.
    const onFocus = () => { focused = true; sync(); };
    const onBlur = () => { focused = false; sync(); };
    const resume = () => { waiting = false; sync(); };
    const hold = () => { waiting = true; sync(); };
    const motionChanged = () => { reset(); sync(); };
    const events = { timeupdate: sync, playing: resume, waiting: hold, seeking: sync,
      seeked: resume, pause: sync, ended: sync, ratechange: sync };
    for (const [event, handler] of Object.entries(events)) media.addEventListener(event, handler);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    motion?.addEventListener?.('change', motionChanged);
    reset();
    sync();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      for (const [event, handler] of Object.entries(events)) media.removeEventListener(event, handler);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      motion?.removeEventListener?.('change', motionChanged);
      tracks.forEach(({ animation }) => animation?.cancel());
    };
  }, [audio, line]);

  // Sample the same spectrum at adjacent word boundaries, so uneven word
  // groups and different lyric formats don't change where the colors fall.
  const widths = line.words.map(word => Array.from(word.text).length);
  const width = widths.reduce((sum, length) => sum + length, 0) || 1;
  let offset = 0;
  return (
    <span className="nr-lyric-main nr-karaoke" aria-hidden="true" ref={root}>
      {line.words.map((word, i) => {
        const start = spectrumHue(offset / width);
        offset += widths[i];
        const end = spectrumHue(offset / width);
        return (
          <span className="nr-sung-word" key={i} style={{ '--lyric-hue-start': start, '--lyric-hue-end': end }}>
            {word.text}<span className="nr-sung-fill" data-text={word.text} />
          </span>
        );
      })}
    </span>
  );
}
