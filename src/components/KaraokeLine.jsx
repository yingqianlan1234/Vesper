import React, { useLayoutEffect, useRef } from 'react';

const covered = 'inset(0 100% 0 0)';
const revealed = 'inset(0 0% 0 0)';

// Each overlay uses the boundaries of one sung syllable or word from the source.
// Only currently sung tokens change on each video frame; the audio clock owns their progress.
export function KaraokeLine({ line, audio }) {
  const root = useRef(null);

  useLayoutEffect(() => {
    const media = audio.current;
    if (!media || !root.current) return;
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const tracks = Array.from(root.current.querySelectorAll('.nr-sung-fill'), (element, i) => {
      const { start, end = start } = line.words[i];
      // A paused Web Animation lets WebKit reveal an already drawn layer.
      // Its timeline is sampled explicitly: media "playing" can precede audible playback.
      const animation = element.animate?.([{ clipPath: covered }, { clipPath: revealed }], {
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
    const reveal = (track, fraction) => {
      if (track.fraction === fraction) return;
      track.fraction = fraction;
      if (track.animation) track.animation.currentTime = fraction * 1000;
      else track.element.style.clipPath = 'inset(0 ' + ((1 - fraction) * 100) + '% 0 0)';
    };
    const reset = () => {
      next = 0;
      singing.clear();
      tracks.forEach(track => reveal(track, 0));
    };
    const sample = () => {
      frame = 0;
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
      if ((singing.size || next < tracks.length) && !media.paused && !media.seeking &&
          !media.ended && !waiting && !document.hidden && window.requestAnimationFrame) {
        frame = window.requestAnimationFrame(sample);
      }
    };
    const sync = () => {
      if (frame) window.cancelAnimationFrame(frame);
      sample();
    };
    const resume = () => { waiting = false; sync(); };
    const hold = () => { waiting = true; sync(); };
    const motionChanged = () => { reset(); sync(); };
    const events = { timeupdate: sync, playing: resume, waiting: hold, seeking: sync,
      seeked: resume, pause: sync, ended: sync, ratechange: sync };
    for (const [event, handler] of Object.entries(events)) media.addEventListener(event, handler);
    document.addEventListener('visibilitychange', sync);
    motion?.addEventListener?.('change', motionChanged);
    reset();
    sync();
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      for (const [event, handler] of Object.entries(events)) media.removeEventListener(event, handler);
      document.removeEventListener('visibilitychange', sync);
      motion?.removeEventListener?.('change', motionChanged);
      tracks.forEach(({ animation }) => animation?.cancel());
    };
  }, [audio, line]);

  return (
    <span className="nr-lyric-main nr-karaoke" aria-hidden="true" ref={root}>
      {line.words.map((word, i) => (
        <span className="nr-sung-word" key={i} style={{ '--hue': 187 + 142 * i / Math.max(1, line.words.length - 1) }}>
          {word.text}<span className="nr-sung-fill" data-text={word.text} />
        </span>
      ))}
    </span>
  );
}
