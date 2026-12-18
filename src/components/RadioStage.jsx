import { CoverStage } from './CoverStage.jsx';
import { useDelayedProgress } from '../hooks/useUiTiming.js';
import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { artist, album } from '../utils/format.js';
import { SongArtwork, SourceTag } from './Artwork.jsx';
import { Icon } from './Icons.jsx';
import { useStageMotion } from '../hooks/useStageMotion.js';

const DECK_EASING = 'cubic-bezier(.24, .78, .28, 1)';
const DECK_DURATION = 280;
const DECK_SLOTS = Object.freeze({
  prev2: { y: 20, rot: -5, opacity: 0.36, z: 2 },
  prev1: { y: 10, rot: -2.5, opacity: 0.68, z: 3 },
  now: { y: 0, rot: 0, opacity: 1, z: 6 },
  next1: { y: 12, rot: 2.5, opacity: 0.68, z: 3 },
});

const deckCardId = (track, index) =>
  track ? `${track.provider || ''}:${track.id}:${index}` : '';

// 合并后的一体化沉浸舞台：左侧封面波段与曲目控制 + 右侧常驻大字号实时滚动歌词
export const RadioStage = memo(function RadioStage({
  song,
  activeProvider,
  playingQueue,
  lyricSlot,
  stageStyle = 'classic',
  playing,
  lyrics,
  indexStore,
  lyricStatus,
  exiting = false,
  entering = false,
  play,
  trackQuality,
  neteaseSignedIn,
  canLike,
  canCollect,
  canTrashFm,
  isLiked,
  likeBusy,
  fmTrashBusy,
  fmError,
  fmStageFocus = false,
  waitingFmProvider,
  onRetryFm,
  onToggleLike,
  onOpenPlaylistPicker,
  onMoments,
  onTrashFm,
}) {
  const preparingFm = useDelayedProgress(!song && !fmError && waitingFmProvider);
  const motion = useStageMotion() && !exiting && !entering;
  const tracks = playingQueue?.tracks || [];
  const curIdx = playingQueue && song ? playingQueue.index : -1;
  const songKey = song ? `${song.provider}:${song.id}` : 'empty';

  // 根据前后曲目切换索引推导过渡方向，不重挂载外层播控按钮以免丢失焦点
  const prevTrackRef = useRef({ songKey, index: curIdx, headingDir: 'same' });
  let dir = 'same';
  if (prevTrackRef.current.songKey !== songKey) {
    if (prevTrackRef.current.index >= 0 && curIdx >= 0 && curIdx < prevTrackRef.current.index) {
      dir = 'prev';
    } else {
      dir = 'next';
    }
  }
  // 播放状态异步更新不应在标题入场过渡中途撤掉方向类。
  const headingDir = dir === 'same' ? prevTrackRef.current.headingDir : dir;
  useLayoutEffect(() => {
    prevTrackRef.current = { songKey, index: curIdx, headingDir };
  }, [songKey, curIdx, headingDir]);

  const prev2 = curIdx >= 2 ? tracks[curIdx - 2] : null;
  const prev1 = curIdx >= 1 ? tracks[curIdx - 1] : null;
  const next1 = curIdx >= 0 && curIdx + 1 < tracks.length ? tracks[curIdx + 1] : null;

  const deckWaveRef = useRef(null);
  const deckNodeRefs = useRef({ prev2: null, prev1: null, now: null, next1: null });
  const deckAnimsRef = useRef([]);
  const deckSnapshotRef = useRef({ songKey: null, curIdx: -1, cards: new Map() });
  const ghostNodeRef = useRef(null);
  const ghostAnimRef = useRef(null);
  const [ghostCard, setGhostCard] = useState(null);

  const currentDeckSlots = [
    { slot: 'prev2', track: prev2, index: curIdx - 2, variant: 'is-prev-2' },
    { slot: 'prev1', track: prev1, index: curIdx - 1, variant: 'is-prev-1' },
    { slot: 'now', track: song, index: curIdx },
    { slot: 'next1', track: next1, index: curIdx + 1, variant: 'is-next-1' },
  ].filter(item => item.track).map(item => ({ ...item, cardKey: deckCardId(item.track, item.index) }));
  const latestDeckRef = useRef({ songKey, curIdx, dir, song, slots: currentDeckSlots });
  latestDeckRef.current = { songKey, curIdx, dir, song, slots: currentDeckSlots };

  useLayoutEffect(() => {
    const waveEl = deckWaveRef.current;
    const { slots, dir: moveDir, songKey: nextSongKey, curIdx: nextIdx } = latestDeckRef.current;
    const liveNodes = deckNodeRefs.current;

    const cleanupDeckStyles = () => {
      waveEl?.classList.remove('is-deck-animating');
      for (const el of Object.values(liveNodes)) {
        if (el) el.style.zIndex = '';
      }
    };

    const prevSnapshot = deckSnapshotRef.current;
    const prevCards = prevSnapshot.cards;
    const liveCardState = new Map();

    // Capture in-flight card centers before canceling so rapid skips stay smooth.
    for (const [key, entry] of prevCards.entries()) {
      const liveEl = entry.el?.isConnected ? entry.el : null;
      const rect = liveEl?.getBoundingClientRect?.();
      const style = liveEl && window.getComputedStyle(liveEl);
      const transform = style?.transform && style.transform !== 'none' && window.DOMMatrixReadOnly
        ? new window.DOMMatrixReadOnly(style.transform) : null;
      // offsetWidth ignores the current transform. Using it directly on a reversal
      // would make a half-grown sleeve jump to full size before shrinking again.
      liveCardState.set(key, {
        ...entry,
        rect: rect?.width ? rect : entry.rect,
        size: (liveEl?.offsetWidth || entry.size) * (transform ? Math.hypot(transform.a, transform.b) : 1),
        rot: transform ? Math.atan2(transform.b, transform.a) * 180 / Math.PI : entry.rot,
        opacity: style?.opacity ? Number(style.opacity) : entry.opacity,
      });
    }

    for (const anim of deckAnimsRef.current) {
      try {
        anim.cancel();
      } catch {}
    }
    deckAnimsRef.current = [];
    if (ghostAnimRef.current) {
      try {
        ghostAnimRef.current.cancel();
      } catch {}
      ghostAnimRef.current = null;
    }
    cleanupDeckStyles();

    const waveRect = waveEl?.getBoundingClientRect?.();
    const canRunDeck =
      Boolean(waveEl) &&
      Boolean(waveRect && waveRect.width > 0) &&
      motion &&
      typeof waveEl?.animate === 'function';

    const measureCurrent = () => {
      const nextCards = new Map();
      for (const item of slots) {
        const el = liveNodes[item.slot];
        if (!el) continue;
        const rect = el.getBoundingClientRect?.();
        const size = el.offsetWidth || rect?.width || 0;
        if (!rect || rect.width <= 0 || size <= 0) continue;
        const meta = DECK_SLOTS[item.slot];
        nextCards.set(item.cardKey, {
          slot: item.slot,
          song: item.track,
          el,
          rect,
          size,
          rot: meta.rot,
          opacity: meta.opacity,
        });
      }
      return nextCards;
    };

    const trackChanged =
      prevSnapshot.songKey !== null &&
      (prevSnapshot.songKey !== nextSongKey || prevSnapshot.curIdx !== nextIdx);

    if (canRunDeck && trackChanged) waveEl.classList.add('is-deck-animating');
    const nextCards = measureCurrent();
    if (!canRunDeck || !trackChanged || !prevCards.size || !nextCards.size) {
      cleanupDeckStyles();
      setGhostCard(null);
      deckSnapshotRef.current = { songKey: nextSongKey, curIdx: nextIdx, cards: nextCards };
      return;
    }

    const dirSign = moveDir === 'prev' ? -1 : 1;
    const nextMainEntry = [...nextCards.values()].find(item => item.slot === 'now') || null;
    const prevMainPair = [...liveCardState.entries()].find(([, item]) => item.slot === 'now') || null;
    const animations = [];

    if (prevMainPair && nextMainEntry && !nextCards.has(prevMainPair[0])) {
      const [oldMainKey, oldMain] = prevMainPair;
      const dx =
        oldMain.rect.left +
        oldMain.rect.width / 2 -
        (nextMainEntry.rect.left + nextMainEntry.rect.width / 2);
      const dy =
        oldMain.rect.top +
        oldMain.rect.height / 2 -
        (nextMainEntry.rect.top + nextMainEntry.rect.height / 2);
      const scale = oldMain.size > 0 && nextMainEntry.size > 0 ? oldMain.size / nextMainEntry.size : 1;
      setGhostCard({
        key: `${oldMainKey}:${nextSongKey}:${nextIdx}`,
        song: oldMain.song,
        dx,
        dy,
        scale,
        rot: oldMain.rot,
        opacity: oldMain.opacity,
        dirSign,
      });
    } else {
      setGhostCard(null);
    }

    for (const [cardKey, nextItem] of nextCards.entries()) {
      const meta = DECK_SLOTS[nextItem.slot];
      const baseTransform = `translate3d(0, ${meta.y}px, 0) scale(1) rotate(${meta.rot}deg)`;
      const oldItem = liveCardState.get(cardKey);
      nextItem.el.style.zIndex = String(meta.z);

      let frames = null;
      let duration = DECK_DURATION;
      if (oldItem && oldItem.rect && oldItem.size > 0) {
        const dx =
          oldItem.rect.left +
          oldItem.rect.width / 2 -
          (nextItem.rect.left + nextItem.rect.width / 2);
        const dy =
          oldItem.rect.top +
          oldItem.rect.height / 2 -
          (nextItem.rect.top + nextItem.rect.height / 2) +
          meta.y;
        const startScale = oldItem.size / nextItem.size;
        const startTransform = `translate3d(${dx}px, ${dy}px, 0) scale(${startScale}) rotate(${oldItem.rot}deg)`;

        // A single uninterrupted glide: let the real slot positions provide
        // the depth instead of adding a second vertical arc and overshoot.
        if (oldItem.slot !== nextItem.slot || Math.abs(dx) > .5 ||
            Math.abs(dy - meta.y) > .5 || Math.abs(startScale - 1) > .01) {
          frames = [
            { transform: startTransform, opacity: oldItem.opacity },
            { transform: baseTransform, opacity: meta.opacity },
          ];
          if (nextItem.slot !== 'now' && oldItem.slot !== 'now') duration = 240;
        }
      } else {
        const main = nextItem.slot === 'now';
        const shift = main ? dirSign * 32 : nextItem.slot === 'next1' ? 20 : -20;
        frames = [
          {
            transform: `translate3d(${shift}px, ${meta.y}px, 0) scale(.94) rotate(${meta.rot}deg)`,
            opacity: main ? .45 : 0,
          },
          { transform: baseTransform, opacity: meta.opacity },
        ];
        duration = main ? 300 : 230;
      }

      if (frames && typeof nextItem.el.animate === 'function') {
        const anim = nextItem.el.animate(frames, {
          duration,
          easing: DECK_EASING,
          fill: 'none',
        });
        animations.push(anim);
      }
    }

    deckAnimsRef.current = animations;
    const finishedPromises = animations.map(anim => anim.finished).filter(Boolean);
    if (finishedPromises.length) {
      Promise.all(finishedPromises).then(
        () => {
          if (deckAnimsRef.current !== animations) return;
          deckAnimsRef.current = [];
          cleanupDeckStyles();
        },
        () => {}
      );
    } else {
      cleanupDeckStyles();
    }

    deckSnapshotRef.current = { songKey: nextSongKey, curIdx: nextIdx, cards: nextCards };
  }, [songKey, curIdx, motion]);

  useLayoutEffect(() => {
    const el = ghostNodeRef.current;
    if (!ghostCard || !el || typeof el.animate !== 'function' || !motion) return undefined;
    const anim = el.animate(
      [
        {
          transform: `translate3d(${ghostCard.dx}px, ${ghostCard.dy}px, 0) scale(${ghostCard.scale}) rotate(${ghostCard.rot}deg)`,
          opacity: ghostCard.opacity,
          offset: 0,
        },
        {
          transform: `translate3d(${ghostCard.dirSign * -24}px, 0, 0) scale(.94) rotate(0deg)`,
          opacity: 0,
          offset: 1,
        },
      ],
      { duration: 210, easing: DECK_EASING, fill: 'forwards' }
    );
    ghostAnimRef.current = anim;
    anim.finished.then(
      () => {
        if (ghostAnimRef.current !== anim) return;
        ghostAnimRef.current = null;
        setGhostCard(current => (current?.key === ghostCard.key ? null : current));
      },
      () => {}
    );
    return () => {
      try {
        anim.cancel();
      } catch {}
    };
  }, [ghostCard, motion]);

  useEffect(
    () => () => {
      for (const anim of deckAnimsRef.current) {
        try {
          anim.cancel();
        } catch {}
      }
      deckAnimsRef.current = [];
      if (ghostAnimRef.current) {
        try {
          ghostAnimRef.current.cancel();
        } catch {}
        ghostAnimRef.current = null;
      }
    },
    []
  );

  const albumName = song ? album(song).name : '';
  const sourceProvider = song?.provider || waitingFmProvider;
  const showNeteaseActions = neteaseSignedIn && song?.provider === 'netease';
  const actions = (
    <div className="nr-stage-actions">
      {showNeteaseActions && canLike && (
        <button
          type="button"
          className={'nr-stage-act-btn nr-heart-btn' + (isLiked ? ' is-liked' : '')}
          aria-label={isLiked ? '取消喜欢' : '喜欢这首歌'}
          aria-pressed={isLiked}
          title={isLiked ? '取消喜欢' : '喜欢'}
          disabled={likeBusy}
          onClick={onToggleLike}
        >
          <Icon name={isLiked ? 'heartFill' : 'heart'} className="nr-icon is-sm" />
        </button>
      )}
      {canCollect && (
        <button
          type="button"
          className="nr-stage-act-btn"
          aria-label="收藏到歌单"
          title="收藏到歌单"
          onClick={onOpenPlaylistPicker}
        >
          <Icon name="plus" className="nr-icon is-sm" />
        </button>
      )}
      <button type="button" className="nr-stage-act-btn" aria-label="记片刻"
        title="记片刻" aria-haspopup="dialog" onClick={onMoments}>
        <Icon name="moment" className="nr-icon is-sm" />
      </button>
      {showNeteaseActions && canTrashFm && (
        <button
          type="button"
          className="nr-stage-act-btn nr-dislike-btn"
          aria-label="私人 FM 不喜欢并跳过"
          title="不喜欢并跳过"
          disabled={fmTrashBusy}
          onClick={onTrashFm}
        >
          <Icon name="dislike" className="nr-icon is-sm" />
        </button>
      )}
    </div>
  );
  const alternative = song && stageStyle !== 'classic' && !(fmError && (fmStageFocus || playingQueue?.type === 'fm'));
  return (
    <section
      className={'lw-stage nr-radio-stage is-unified' + (exiting ? ' is-exiting' : '')}
      inert={exiting || entering}
      aria-label="正在播放与歌词"
    >
      {alternative ? (
        <CoverStage key={stageStyle + songKey} mode={stageStyle} song={song} running={playing && motion}
          lyrics={lyrics} indexStore={indexStore} status={lyricStatus} actions={actions}
          trial={trackQuality?.isTrial && song.provider === 'netease'} />
      ) : (
      <div className="nr-radio-center">
        {/* 左侧：横向错落封面电台波段 + 曲目信息 */}
        <div className="nr-stage-deck">
          <div ref={deckWaveRef} className="nr-cover-wave">
            {/* A sleeve always selects the pictured queue entry. Transport keys still follow shuffle. */}
            {currentDeckSlots.map(({ slot, track, index, variant }) => slot !== 'now' && (
              <React.Fragment key={slot}>
                <button
                  ref={node => { deckNodeRefs.current[slot] = node; }}
                  type="button"
                  className={`nr-wave-card ${variant}`}
                  aria-label={`播放 ${track.name}`}
                  onClick={() => play(track, { ...playingQueue, index })}
                >
                  <span className="nr-wave-card-inner">
                    <SongArtwork song={track} size={slot === 'prev2' ? 240 : 320} className="nr-wave-img" />
                  </span>
                </button>
                <span className="nr-sleeve-hint" aria-hidden="true">
                  <Icon name="play" className="nr-icon is-xs" />
                  <span dir="auto">{track.name}</span>
                </span>
              </React.Fragment>
            ))}

            <span className="nr-stage-halo" aria-hidden="true" />
            {ghostCard && (
              <div key={ghostCard.key} ref={ghostNodeRef} className="nr-wave-ghost" aria-hidden="true">
                <SongArtwork song={ghostCard.song} size={800} className="lw-stage-image" variant="stage" />
              </div>
            )}
            <div
              ref={node => {
                deckNodeRefs.current.now = node;
              }}
              className="lw-stage-cover nr-wave-now"
            >
              <div className="nr-wave-art-frame">
                <SongArtwork song={song} size={800} className="lw-stage-image" variant="stage" />
              </div>
            </div>
          </div>
          <div className="nr-wave-caption">
            <span className="lw-stage-source">
              {sourceProvider ? <SourceTag provider={sourceProvider} browsing={activeProvider} /> : '尚未播放'}
              {(playingQueue?.type === 'fm' || waitingFmProvider) && <span className="nr-fm-chip">私人 FM</span>}
              {trackQuality?.isTrial && song?.provider === 'netease' && (
                <span className="nr-trial-chip" title="当前播放为试听片段">
                  试听
                </span>
              )}
            </span>
            {tracks.length > 0 && curIdx >= 0 && (
              <span
                aria-hidden="true"
                className="nr-tuning-scale"
                style={{ '--nr-position': tracks.length === 1 ? 0.5 : curIdx / (tracks.length - 1) }}
              />
            )}
          </div>

          <div className="lw-stage-info nr-stage-info">
            <div key={songKey} className="nr-stage-heading" data-dir={headingDir}>
              <h1 title={song?.name}>{song?.name || (waitingFmProvider ? '私人 FM' : '从一首歌开始')}</h1>
              <div className="nr-stage-meta-row">
                <p title={song ? [artist(song), albumName].filter(Boolean).join(' · ') : undefined}>
                  {song
                    ? [artist(song), albumName].filter(Boolean).join(' · ')
                    : preparingFm ? '正在准备私人 FM…' : ''}
                </p>
                {song && (
                  actions
                )}
              </div>
            </div>

            {(playingQueue?.type === 'fm' || fmStageFocus || !song) && fmError && (
              <div className="nr-stage-fm-alert" role="alert">
                <span>{fmError}</span>
                <button type="button" className="nr-soft-btn" onClick={onRetryFm}>
                  重试私人 FM
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 右侧：常驻完整大歌词 */}
        <div className="nr-stage-lyric-pane">{lyricSlot}</div>
      </div>
      )}
    </section>
  );
});
