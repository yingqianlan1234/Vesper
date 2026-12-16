import { useDelayedProgress } from '../hooks/useUiTiming.js';
import React, { memo, useEffect, useState } from 'react';
import { lyricIndexAt } from '../lyrics.js';
import { time } from '../utils/format.js';

// 进度更新严格收口在这个小组件内部，不触发主页面重绘。
export const PlaybackProgress = memo(function PlaybackProgress({ audio, lyrics = [], restored, onSeek, onSeekEnd, variant }) {
  const [hoverAt, setHoverAt] = useState(null);
  const [directSeek, setDirectSeek] = useState(false);
  const showHover = useDelayedProgress(hoverAt !== null);
  const [elapsed, setElapsed] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    const readPosition = () => setElapsed(Math.floor(Number.isFinite(a.currentTime) ? a.currentTime : 0));
    let deferred = false;
    const progress = () => {
      deferred = document.visibilityState === 'hidden';
      if (!deferred) readPosition();
    };
    const syncVisible = () => {
      // Hidden WebViews may omit timeupdate. Preserve a paused restore unless
      // the media clock actually emitted an update or seek while hidden.
      if (document.visibilityState !== 'hidden' && (deferred || !a.paused)) progress();
    };
    const metadata = () => {
      setHoverAt(null);
      setDuration(Number.isFinite(a.duration) ? a.duration : 0);
      deferred = false;
      readPosition();
    };
    const clear = () => {
      deferred = false;
      setHoverAt(null);
      setElapsed(0);
      setDuration(0);
    };
    document.addEventListener('visibilitychange', syncVisible);
    a.addEventListener('timeupdate', progress);
    a.addEventListener('seeked', progress);
    a.addEventListener('loadedmetadata', metadata);
    a.addEventListener('durationchange', metadata);
    a.addEventListener('emptied', clear);
    metadata();
    return () => {
      document.removeEventListener('visibilitychange', syncVisible);
      a.removeEventListener('timeupdate', progress);
      a.removeEventListener('seeked', progress);
      a.removeEventListener('loadedmetadata', metadata);
      a.removeEventListener('durationchange', metadata);
      a.removeEventListener('emptied', clear);
    };
  }, [audio]);

  useEffect(() => {
    if (restored) {
      setElapsed(restored.position);
      setDuration(restored.duration);
    }
  }, [restored]);

  const ratio = duration ? Math.min(100, (elapsed / duration) * 100) : 0;

  const previewAt = duration && (directSeek || showHover) && hoverAt !== null ? Math.min(duration, hoverAt) : null;
  const cue = previewAt === null ? null : lyrics[lyricIndexAt(lyrics, previewAt)]?.text?.trim();
  const previewPointer = e => {
    if (!duration) return;
    const { left, width } = e.currentTarget.getBoundingClientRect();
    // Match the range thumb's travel and one-second step.
    const fraction = (e.clientX - left - 7) / Math.max(1, width - 14);
    setHoverAt(Math.min(duration, Math.max(0, Math.round(fraction * duration))));
  };

  return (
    <div className="progress" data-variant={variant}>
      <span className="progress-time">{duration ? time(elapsed) : '--:--'}</span>
      <div className="nr-seek-track">
        <input
          type="range"
          aria-label="播放进度"
          aria-valuetext={duration ? `${time(elapsed)}，共 ${time(duration)}` : '时长未知'}
          style={{ '--nr-p': `${ratio}%` }}
          min="0"
          max={duration || 0}
          value={Math.min(elapsed, duration || 0)}
          disabled={!duration}
          onPointerDown={e => {
            setDirectSeek(true);
            previewPointer(e);
          }}
          onPointerMove={e => {
            // Native touch dragging reports its actual slider position via onChange.
            if (e.pointerType !== 'touch') {
              setDirectSeek(Boolean(e.buttons));
              previewPointer(e);
            }
          }}
          onPointerLeave={() => setHoverAt(null)}
          onPointerCancel={() => setHoverAt(null)}
          onBlur={() => setHoverAt(null)}
          onPointerUp={e => {
            if (e.pointerType === 'touch') setHoverAt(null);
            onSeekEnd?.(e);
          }}
          onKeyUp={e => {
            setHoverAt(null);
            onSeekEnd?.(e);
          }}
          onChange={e => {
            const next = Number(e.target.value);
            setDirectSeek(true);
            setHoverAt(next);
            onSeek(next);
            setElapsed(next);
          }}
        />
        {previewAt !== null && (
          <span className="nr-seek-tip" aria-hidden="true"
            style={{ '--seek-anchor': `${previewAt / duration * 100}%` }}>
            <span>{time(previewAt)}</span>
            {cue && <span className="nr-seek-lyric" dir="auto">{cue}</span>}
          </span>
        )}
      </div>
      <span className="progress-time">
        {duration ? `−${time(Math.max(0, duration - elapsed))}` : '--:--'}
      </span>
    </div>
  );
});
