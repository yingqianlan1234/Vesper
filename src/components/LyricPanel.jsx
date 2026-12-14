import React, { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVisibleLyricIndex } from '../hooks/useVisibleLyricIndex.js';
import { useStageMotion } from '../hooks/useStageMotion.js';
import { KaraokeLine } from './KaraokeLine.jsx';
import { LyricCopyDialog } from './LyricCopyDialog.jsx';
import { Icon } from './Icons.jsx';

const rowShift = row => parseFloat(window.getComputedStyle(row).translate?.split(' ')[1]) || 0;

function lyricButton(line, i, actions, canMark, { activeIndex = -1, audio, showTrans, showRomaji } = {}) {
  const distance = Math.abs(i - activeIndex);
  const current = i === activeIndex;
  const karaoke = current && audio && line.words?.length > 0;
  return (
    <button
      key={i}
      type="button"
      className={'lyric-line' + (current ? ' current-line' : '')}
      aria-current={current ? 'true' : undefined}
      aria-label={karaoke
        ? [line.text, showRomaji && line.romaji, showTrans && line.translation].filter(Boolean).join('，')
        : undefined}
      data-depth={activeIndex < 0 ? 3 : Math.min(3, distance)}
      data-moment-row={canMark ? i : undefined}
      title={canMark ? '点击跳转 · 右键收藏这一句' : undefined}
      onClick={() => actions.current.onSeek(line.at)}
    >
      {karaoke
        ? <KaraokeLine line={line} audio={audio} />
        : <span className="nr-lyric-main">{line.text}</span>}
      {showRomaji && line.romaji && distance <= 2 && (
        <small className="nr-lyric-romaji">{line.romaji}</small>
      )}
      {showTrans && line.translation && distance <= 1 && (
        <small className="lw-lyric-translation">{line.translation}</small>
      )}
    </button>
  );
}

export const LyricPanel = memo(function LyricPanel({
  lyrics,
  songName,
  index,
  indexStore,
  audio,
  status,
  onClose,
  onSeek,
  onMoment,
  canSaveMoment,
  stage,
  embedded = false,
  transitioning = false,
}) {
  const storeIndex = useVisibleLyricIndex(indexStore);
  const activeIndex = indexStore ? storeIndex : index;
  const motion = useStageMotion();
  const box = useRef(null);
  const heldPointer = useRef(null);
  const timer = useRef(null);
  const rowAnimations = useRef(new Map());
  const rowOffsets = useRef(new Map());
  const stopRowMotion = () => {
    for (const animation of rowAnimations.current.values()) animation.cancel();
    rowAnimations.current.clear();
  };
  const [following, setFollowing] = useState(true);
  const [copySnapshot, setCopySnapshot] = useState(null);
  const [showTrans, setShowTrans] = useState(true);
  const [showRomaji, setShowRomaji] = useState(false);

  // A cue only changes the active row and two neighbors on either side.
  // Keep every other button (including tab order and seek targets) in place.
  const actions = useRef({ onSeek });
  useLayoutEffect(() => { actions.current = { onSeek }; }, [onSeek]);
  const canMark = Boolean(onMoment);
  const momentHintId = useId();
  const showMomentHint = canMark && canSaveMoment && lyrics.length > 0;
  const plainRows = useMemo(() =>
    lyrics.map((line, i) => lyricButton(line, i, actions, canMark)), [lyrics, canMark]);
  const rows = plainRows.slice();
  const focus = { activeIndex, audio, showTrans, showRomaji };
  for (let i = Math.max(0, activeIndex - 2); i <= Math.min(lyrics.length - 1, activeIndex + 2); i++) {
    rows[i] = lyricButton(lyrics[i], i, actions, canMark, focus);
  }

  const [hasTranslation, hasRomaji] = useMemo(
    () => [lyrics.some(line => !!line.translation), lyrics.some(line => !!line.romaji)],
    [lyrics]
  );

  const resumeAfterIdle = useCallback(() => {
    clearTimeout(timer.current);
    if (heldPointer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setFollowing(true);
    }, 5000);
  }, []);

  const suspend = event => {
    if (event?.type === 'pointerdown') heldPointer.current = event.pointerId ?? 0;
    const container = box.current;
    // FLIP has already scrolled the container to its destination. Carry the
    // unfinished visual offset into scrollTop before the user takes over.
    if (container && rowAnimations.current.size) {
      const current = container.querySelector('[aria-current="true"]');
      const top = container.scrollTop - (current ? rowShift(current) : 0);
      stopRowMotion();
      container.scrollTop = top;
    } else if (following && container?.scrollTo) {
      container.scrollTo({ top: container.scrollTop, behavior: 'auto' });
    }
    setFollowing(false);
    resumeAfterIdle();
  };

  useEffect(() => {
    const release = event => {
      if (heldPointer.current === null ||
          (event.pointerId != null && event.pointerId !== heldPointer.current)) return;
      heldPointer.current = null;
      resumeAfterIdle();
    };
    // A scrollbar drag can end outside the panel.
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', release);
      stopRowMotion();
      clearTimeout(timer.current);
    };
  }, [resumeAfterIdle]);

  const prevLyricsRef = useRef(lyrics);
  const hasPositioned = useRef(false);

  useLayoutEffect(() => {
    const container = box.current;
    if (transitioning && hasPositioned.current && container?.scrollTo) {
      stopRowMotion();
      container.scrollTo({ top: container.scrollTop, behavior: 'auto' });
    }
  }, [transitioning]);

  useLayoutEffect(() => {
    const changed = prevLyricsRef.current !== lyrics;
    prevLyricsRef.current = lyrics;
    if (changed || activeIndex < 0) {
      stopRowMotion();
      rowOffsets.current.clear();
      hasPositioned.current = false;
    }
    if (changed && !following) {
      heldPointer.current = null;
      clearTimeout(timer.current);
      setFollowing(true);
    }
    const container = box.current;
    if ((!following && !changed) || activeIndex < 0 || !container) return;
    if (transitioning && hasPositioned.current && !changed) return;
    const current = container.querySelector('[aria-current="true"]');
    if (!current) return;
    // Use scroll-container coordinates, independent of the stage's animated clipping.
    const target = Math.max(
      0,
      Math.min(
        container.scrollHeight - container.clientHeight,
        current.offsetTop - (container.clientHeight - current.offsetHeight) / 2
      )
    );
    const initial = !hasPositioned.current;
    hasPositioned.current = true;
    const delta = target - container.scrollTop;
    const snap = !motion || initial || changed || transitioning ||
      (container.clientHeight > 0 && Math.abs(delta) > container.clientHeight * .85);
    const rows = container.children;
    const radius = Math.ceil(container.clientHeight / 32) + 2;
    const offsets = new Map();
    const moves = [];
    for (let i = Math.max(0, activeIndex - radius); i <= Math.min(rows.length - 1, activeIndex + radius); i++) {
      const row = rows[i];
      const top = row.offsetTop;
      offsets.set(row, top);
      if (!snap && row.animate) {
        // Retarget from the visible position, including any unfinished previous transition.
        const previous = rowAnimations.current.get(row);
        const shift = previous && previous.playState !== 'finished' ? rowShift(row) : 0;
        const distance = (rowOffsets.current.get(row) ?? top) - top + delta + shift;
        // No need for a Web Animation if the whole path is outside the clip.
        const end = top - target;
        if (Math.min(end, end + distance) > container.clientHeight ||
            Math.max(end, end + distance) + row.offsetHeight < 0) continue;
        moves.push({ row, distance });
      }
    }
    stopRowMotion();
    rowOffsets.current = offsets;
    if (container.scrollTo) {
      container.scrollTo({ top: target, behavior: snap || moves.length ? 'auto' : 'smooth' });
    } else {
      container.scrollTop = target;
    }
    // One trajectory for the whole verse; no delayed tail behind short cues.
    const duration = Math.abs(delta) > 110 ? 300 : 240;
    for (const { row, distance } of moves) {
      if (Math.abs(distance) < 1) continue;
      rowAnimations.current.set(row, row.animate([
        { translate: '0 ' + distance + 'px' }, { translate: '0 0px' },
      ], { duration, easing: 'cubic-bezier(.24, .78, .28, 1)' }));
    }
  }, [activeIndex, following, lyrics, transitioning, showRomaji, showTrans, motion]);

  return (
    <div
      className={'lyric-panel' + (embedded ? ' is-embedded' : '')}
      data-stage={stage ? 'true' : 'false'}
    >
      <div className="nr-lyric-header">
        <div className="nr-lyric-title-group">
          {(hasTranslation || hasRomaji) && (
            <div className="nr-lyric-toggles" role="group" aria-label="歌词显示选项">
              {hasTranslation && (
                <button
                  type="button"
                  className={'nr-pill-toggle' + (showTrans ? ' is-on' : '')}
                  aria-pressed={showTrans}
                  onClick={() => setShowTrans(v => !v)}
                >
                  译文
                </button>
              )}
              {hasRomaji && (
                <button
                  type="button"
                  className={'nr-pill-toggle' + (showRomaji ? ' is-on' : '')}
                  aria-pressed={showRomaji}
                  onClick={() => setShowRomaji(v => !v)}
                >
                  音译
                </button>
              )}
            </div>
          )}
          {showMomentHint && (
            <p className="nr-lyric-moment-hint" id={momentHintId}>
              <span>右键歌词，记下这一句</span>
              <span>聚焦歌词后按 <kbd>Shift+F10</kbd></span>
            </p>
          )}
        </div>
        <div className="nr-lyric-actions">
          {!following && (
            <button
              type="button"
              className="lw-lyric-follow"
              onClick={() => {
                if (timer.current) clearTimeout(timer.current);
                timer.current = null;
                box.current?.focus({ preventScroll: true });
                setFollowing(true);
              }}
            >
              回到当前行
            </button>
          )}
          {status === 'ready' && lyrics.length > 0 && (
            <button
              type="button"
              className="nr-pill-toggle"
              aria-haspopup="dialog"
              onClick={event => setCopySnapshot({ lyrics, songName, hasTranslation, opener: event.currentTarget })}
            >
              复制歌词
            </button>
          )}
          {!embedded && (
            <button type="button" className="nr-close-btn" onClick={onClose} aria-label="关闭歌词">
              <Icon name="close" />
            </button>
          )}
        </div>
      </div>

      <div
        ref={box}
        className={'lyric-lines' + (lyrics.length ? ' has-lyrics' : '')}
        onWheel={suspend}
        onScroll={following ? undefined : resumeAfterIdle}
        onTouchStart={suspend}
        onPointerDown={suspend}
        onContextMenu={canMark ? e => {
          const row = e.target.closest?.('button[data-moment-row]');
          const at = row && lyrics[Number(row.dataset.momentRow)]?.at;
          if (!Number.isFinite(at)) return;
          e.preventDefault();
          row.focus({ preventScroll: true });
          onMoment(at);
        } : undefined}
        onKeyDown={e => {
          if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
            suspend();
          }
        }}
        tabIndex={0}
        aria-label="歌词列表"
        aria-describedby={showMomentHint ? momentHintId : undefined}
      >
        {lyrics.length ? (
          rows
        ) : (
          <div className="lw-lyric-state" role={status === 'error' ? 'alert' : 'status'}>
            <strong>
              {status === 'loading'
                ? '正在加载歌词…'
                : status === 'error'
                  ? '歌词加载失败'
                  : status === 'instrumental'
                    ? '纯音乐，暂无歌词'
                    : status === 'idle'
                      ? '点击播放后显示歌词'
                      : '暂无歌词'}
            </strong>
            <span>
              {status === 'loading'
                ? '请稍候'
                : status === 'error'
                  ? '稍后切换歌曲可再次尝试'
                  : status === 'instrumental'
                    ? '请静静聆听'
                    : status === 'idle'
                      ? '这首歌还没有开始播放'
                      : '这首歌暂未提供歌词'}
            </span>
            {status === 'loading' && <i aria-hidden="true" />}
          </div>
        )}
      </div>
      {copySnapshot && (
        <LyricCopyDialog snapshot={copySnapshot} onClose={() => setCopySnapshot(null)} />
      )}
    </div>
  );
});
