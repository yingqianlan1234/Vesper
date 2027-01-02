import { usePanelPresence } from '../hooks/useUiTiming.js';
import { isStop } from '../queue-plans.js';
import React, { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  artist,
  providerLabel,
  SHORTCUT_MODIFIERS,
  SHORTCUT_KEY_GROUPS,
  SHORTCUT_ACTIONS,
  DEFAULT_SHORTCUT_BINDINGS,
  parseShortcutBinding,
  formatShortcutBinding,
  findDuplicateShortcutActions,
  hasTextSelectionShortcutWarning,
} from '../utils/format.js';
import { Icon } from './Icons.jsx';
import { PlaylistCover, SongArtwork, SourceTag } from './Artwork.jsx';
import { customTrackKey } from '../custom-playlists.js';
import { computePlayNextTarget } from '../playback-state.js';
import {
  FALLBACK_APP_VERSION,
  formatBytes,
  formatUpdateChannelLabel,
  isSwitchableSourceError,
  normalizeUpdateChannel,
  parseReleaseNotes,
} from '../updater.js';

export const QueueDrawer = memo(function QueueDrawer({
  stopPlan,
  stopAfter,
  onReturn,
  showQueue,
  setShowQueue,
  confirmClear,
  setConfirmClear,
  activeProvider,
  browsingProvider,
  onSourceChange,
  ws,
  mixedQueue = null,
  song,
  pendingPlay,
  selectedTrack,
  setSelectedTrack,
  play,
  editQueue,
  editMixedQueue,
  reorderQueue,
  reorderMixedQueue,
}) {
  const [rendered, setRendered] = useState(showQueue);
  // Apply inert and the exit style in the same commit that closes the drawer.
  const closing = !showQueue;
  const listRef = useRef(null);
  const currentRowRef = useRef(null);
  const [returnDirection, setReturnDirection] = useState(null);
  const dragRef = useRef(null);
  const ghostRef = useRef(null);
  const scrollRafRef = useRef(null);
  const tracksRef = useRef([]);
  const [dragUi, setDragUi] = useState(null);

  const stopDrag = () => {
    if (scrollRafRef.current != null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    dragRef.current = null;
    setDragUi(null);
  };

  useLayoutEffect(() => {
    if (showQueue) {
      if (!rendered) setRendered(true);
      return undefined;
    }
    if (!rendered) return undefined;
    stopDrag();
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setRendered(false);
      return undefined;
    }
    // The opacity transition normally unmounts the drawer; this also covers
    // a close before first paint or a browser that suppresses transitionend.
    const timer = setTimeout(() => setRendered(false), 220);
    return () => clearTimeout(timer);
  }, [showQueue, rendered]);

  useEffect(
    () => () => {
      if (scrollRafRef.current != null && typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    },
    []
  );

  const isInterlude = mixedQueue?.type === 'interlude';
  const isMixed = Boolean(mixedQueue?.tracks?.length);
  const activeQueue = isMixed ? mixedQueue : ws.queue;
  const tracks = activeQueue?.tracks || [];
  tracksRef.current = tracks;
  const queueTrack = tracks[activeQueue?.index];
  const currentIndex =
    song && queueTrack &&
    (isMixed
      ? song.provider === queueTrack.provider && song.id === queueTrack.id
      : song.provider === activeProvider && song.accountId === queueTrack.accountId &&
        song.id === queueTrack.id)
      ? activeQueue.index
      : -1;
  const canReturn = showQueue && rendered && !closing && !confirmClear && !pendingPlay &&
    !dragUi && currentIndex >= 0;

  const measureReturn = useCallback(() => {
    const list = listRef.current;
    const row = currentRowRef.current;
    if (!canReturn || !list?.clientHeight || !row) {
      setReturnDirection(null);
      return;
    }
    const top = list.scrollTop;
    const bottom = top + list.clientHeight;
    // Wait until the row is beyond the viewport by several rows, not merely clipped.
    const gap = Math.max(52, list.clientHeight * 0.2);
    setReturnDirection(
      row.offsetTop + row.offsetHeight < top - gap ? 'up' :
      row.offsetTop > bottom + gap ? 'down' : null
    );
  }, [canReturn]);

  useLayoutEffect(() => {
    measureReturn();
    const list = listRef.current;
    if (!canReturn || !list || typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(measureReturn);
    observer.observe(list);
    if (currentRowRef.current) observer.observe(currentRowRef.current);
    return () => observer.disconnect();
  }, [canReturn, currentIndex, measureReturn, tracks]);

  const returnToCurrent = () => {
    const list = listRef.current;
    const row = currentRowRef.current;
    if (!canReturn || dragRef.current || !list || !row) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    row.querySelector('.queue-song')?.focus({ preventScroll: true });
    const top = Math.max(0, row.offsetTop - (list.clientHeight - row.offsetHeight) / 2);
    if (list.scrollTo) list.scrollTo({ top, behavior: reduced ? 'instant' : 'smooth' });
    else list.scrollTop = top;
  };

  const isFm = !isMixed && (ws.queue?.type === 'fm' || ws.queue?.source === 'fm');
  const removeAction = isMixed ? editMixedQueue : editQueue;
  const reorderAction = isMixed ? reorderMixedQueue : reorderQueue;
  const canReorder = rendered && !closing && !isFm && !pendingPlay && tracks.length > 1 && Boolean(reorderAction);

  useEffect(() => {
    if (!canReorder) stopDrag();
  }, [canReorder]);

  useEffect(() => {
    if (!canReorder) return undefined;

    const resolveTargetIndex = (clientY, fromIndex) => {
      const listEl = listRef.current;
      if (!listEl) return fromIndex;
      const items = listEl.querySelectorAll('.queue-item');
      if (!items.length) return fromIndex;
      const listRect = listEl.getBoundingClientRect();
      const contentY = clientY - listRect.top + listEl.scrollTop;
      let slot = 0;
      for (let i = 0; i < items.length; i++) {
        const midY = items[i].offsetTop + items[i].offsetHeight / 2;
        if (contentY >= midY) slot = i + 1;
        else break;
      }
      const next = slot > fromIndex ? slot - 1 : slot;
      return Math.max(0, Math.min(items.length - 1, next));
    };

    const syncDropTarget = clientY => {
      const st = dragRef.current;
      const listEl = listRef.current;
      if (!st || !listEl) return;
      st.currentY = clientY;
      if (!st.active) {
        if (Math.abs(clientY - st.startY) < 4) return;
        const items = listEl.querySelectorAll('.queue-item');
        const srcEl = items[st.fromIndex];
        if (!srcEl) return;
        const srcRect = srcEl.getBoundingClientRect();
        const step =
          items.length > 1
            ? Math.max(srcRect.height, items[1].offsetTop - items[0].offsetTop)
            : srcRect.height + 6;
        st.active = true;
        st.left = srcRect.left;
        st.width = srcRect.width;
        st.height = srcRect.height;
        st.rowStep = step || 58;
        st.pointerOffsetY = st.startY - srcRect.top;
      }

      const listRect = listEl.getBoundingClientRect();
      const rawTop = clientY - st.pointerOffsetY;
      const clampedTop = Math.max(
        listRect.top - 10,
        Math.min(listRect.bottom - st.height + 10, rawTop)
      );
      st.top = clampedTop;
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate3d(0, ${clampedTop}px, 0)`;
      }

      const targetIndex = resolveTargetIndex(clientY, st.fromIndex);
      if (!st.uiActive || st.targetIndex !== targetIndex) {
        st.targetIndex = targetIndex;
        st.uiActive = true;
        setDragUi({
          fromIndex: st.fromIndex,
          targetIndex,
          rowStep: st.rowStep,
          left: st.left,
          width: st.width,
          height: st.height,
          initialTop: clampedTop,
          track: tracksRef.current[st.fromIndex] || null,
        });
      }
    };

    const tickAutoScroll = () => {
      const st = dragRef.current;
      const listEl = listRef.current;
      if (!st || !st.active || !listEl) {
        scrollRafRef.current = null;
        return;
      }
      const rect = listEl.getBoundingClientRect();
      const edge = 44;
      let delta = 0;
      if (st.currentY < rect.top + edge) {
        delta = -Math.ceil(((rect.top + edge - st.currentY) / edge) * 10);
      } else if (st.currentY > rect.bottom - edge) {
        delta = Math.ceil(((st.currentY - (rect.bottom - edge)) / edge) * 10);
      }
      if (delta !== 0) {
        listEl.scrollTop += delta;
        syncDropTarget(st.currentY);
      }
      scrollRafRef.current = globalThis.requestAnimationFrame(tickAutoScroll);
    };

    const onPointerMove = e => {
      const st = dragRef.current;
      if (!st || (st.pointerId != null && e.pointerId != null && e.pointerId !== st.pointerId)) return;
      syncDropTarget(e.clientY);
      if (
        st.active &&
        scrollRafRef.current == null &&
        typeof globalThis.requestAnimationFrame === 'function'
      ) {
        scrollRafRef.current = globalThis.requestAnimationFrame(tickAutoScroll);
      }
    };

    const onPointerEnd = e => {
      const st = dragRef.current;
      if (!st || (st.pointerId != null && e.pointerId != null && e.pointerId !== st.pointerId)) return;
      const shouldCommit = st.active && Number.isInteger(st.targetIndex);
      const fromIndex = st.fromIndex;
      const toIndex = st.targetIndex;
      stopDrag();
      if (shouldCommit && toIndex !== fromIndex) {
        reorderAction?.(fromIndex, toIndex);
      }
    };

    const onKeyDown = e => {
      if (e.key === 'Escape' && dragRef.current) {
        e.preventDefault();
        e.stopPropagation();
        stopDrag();
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [canReorder, reorderAction]);

  if (!showQueue && !rendered) return null;

  const focusGripAt = targetIdx => {
    if (typeof globalThis.requestAnimationFrame !== 'function') return;
    globalThis.requestAnimationFrame(() => {
      const grips = listRef.current?.querySelectorAll('.nr-queue-grip');
      grips?.[targetIdx]?.focus();
    });
  };

  return (
    <div
      className={'overlay queue-overlay' + (closing ? ' is-closing' : '')}
      aria-hidden={closing || undefined}
      inert={closing || undefined}
      onTransitionEnd={event => {
        if (closing && event.target === event.currentTarget && event.propertyName === 'opacity') {
          setRendered(false);
        }
      }}
      onClick={() => {
        if (closing) return;
        setShowQueue(false);
        setConfirmClear(false);
      }}
    >
      <div
        className="dialog queue-dialog"
        role={closing ? undefined : 'dialog'}
        aria-modal={closing ? undefined : 'true'}
        aria-label={closing ? undefined : '播放队列'}
        aria-labelledby={closing ? undefined : 'queue-heading'}
        onClick={e => e.stopPropagation()}
      >
        <div className="queue-header">
          <h2 id="queue-heading">
            {isInterlude ? '临时插播' : isMixed
              ? `跨源歌单 · ${mixedQueue.playlistName || '混合队列'}`
              : `${providerLabel(activeProvider)}播放队列`}{' '}
            · {tracks.length} 首
            {tracks.length ? ` · 接下来 ${Math.max(0, tracks.length - activeQueue.index - 1)} 首` : ''}
          </h2>
          <button
            type="button"
            className="nr-soft-btn"
            onClick={() => {
              setShowQueue(false);
              setConfirmClear(false);
            }}
            aria-label="关闭播放队列"
          >
            关闭
          </button>
        </div>

        {!isMixed && song && song.provider !== browsingProvider && (
          <div className="nr-seg-pills nr-queue-sources" role="group" aria-label="队列来源">
            {[[song.provider, '正在听'], [browsingProvider, '正在浏览']].map(([id, label]) => (
              <button key={id} type="button" aria-pressed={activeProvider === id}
                className={'nr-seg-btn' + (activeProvider === id ? ' is-on' : '')}
                onClick={() => {
                  stopDrag();
                  if (listRef.current) listRef.current.scrollTop = 0;
                  onSourceChange(id);
                }}>{label} · {providerLabel(id)}</button>
            ))}
          </div>
        )}

        {isInterlude && mixedQueue.returnTo && (
          <button type="button" className="nr-soft-btn nr-plan-summary" disabled={pendingPlay} onClick={onReturn}>
            返回《{mixedQueue.returnTo.song.name}》
          </button>
        )}
        {stopPlan && (isMixed || song?.provider === activeProvider) && (
          <button type="button" className="nr-soft-btn nr-plan-summary" onClick={() => stopAfter(null)}>
            按顺序播到《{stopPlan.name}》收台 · 取消
          </button>
        )}
        {pendingPlay && (
          <p className="nr-queue-note" role="status">
            歌曲切换中，暂不可修改队列。
          </p>
        )}

        {tracks.length ? (
          <>
            <div className="nr-queue-list-frame">
              {canReturn && returnDirection && (
                <button
                  type="button"
                  className="nr-queue-return"
                  data-direction={returnDirection}
                  aria-label="回到正在播放"
                  title="回到正在播放"
                  onClick={returnToCurrent}
                >
                  <SongArtwork song={song} size={80} className="nr-queue-return-cover" />
                  <Icon name="chevronDown" className="nr-icon is-xs" />
                </button>
              )}
              <div
                className={'queue-list' + (dragUi ? ' is-dragging' : '')}
                ref={listRef}
                onScroll={measureReturn}
              >
              {tracks.map((track, index) => {
                const current = index === currentIndex;
                const marked = isStop(stopPlan, track);
                const picked =
                  selectedTrack?.provider === track.provider &&
                  selectedTrack?.id === track.id &&
                  selectedTrack?.accountId === track.accountId;
                const playNextTarget =
                  !isFm && !current && reorderAction
                    ? computePlayNextTarget(activeQueue?.index ?? -1, index, tracks.length)
                    : -1;
                const isPlaceholder = dragUi?.fromIndex === index;
                let shiftY = 0;
                if (dragUi) {
                  const { fromIndex, targetIndex, rowStep } = dragUi;
                  if (index === fromIndex) {
                    shiftY = (targetIndex - fromIndex) * rowStep;
                  } else if (fromIndex < targetIndex && index > fromIndex && index <= targetIndex) {
                    shiftY = -rowStep;
                  } else if (fromIndex > targetIndex && index >= targetIndex && index < fromIndex) {
                    shiftY = rowStep;
                  }
                }

                return (
                  <div
                    className={
                      'queue-item' +
                      (current ? ' selected' : picked ? ' picked' : '') +
                      (isPlaceholder ? ' is-drag-placeholder' : '')
                    }
                    ref={current ? currentRowRef : undefined}
                    style={
                      dragUi
                        ? { transform: `translate3d(0, ${shiftY}px, 0)` }
                        : undefined
                    }
                    key={`${track.provider || activeProvider}-${track.id}-${index}`}
                  >
                    {isPlaceholder && (
                      <div className="nr-queue-slot-hint" aria-hidden="true">
                        {dragUi.targetIndex === dragUi.fromIndex
                          ? `当前第 ${dragUi.fromIndex + 1} 位`
                          : `松手移至第 ${dragUi.targetIndex + 1} 位`}
                      </div>
                    )}
                    {!isFm && tracks.length > 1 && reorderAction && (
                      <button
                        type="button"
                        className="nr-queue-grip"
                        disabled={pendingPlay}
                        aria-label={`拖动调整 ${track.name} 顺位`}
                        title="按住上下拖动调序（或用 ↑/↓ 键）"
                        onPointerDown={e => {
                          if (!canReorder || e.button !== 0) return;
                          e.preventDefault();
                          dragRef.current = {
                            fromIndex: index,
                            targetIndex: index,
                            startY: e.clientY,
                            currentY: e.clientY,
                            active: false,
                            uiActive: false,
                            pointerId: e.pointerId,
                          };
                        }}
                        onKeyDown={e => {
                          if (!canReorder) return;
                          if (e.key === 'ArrowUp' && index > 0) {
                            e.preventDefault();
                            e.stopPropagation();
                            reorderAction(index, index - 1);
                            focusGripAt(index - 1);
                          } else if (e.key === 'ArrowDown' && index < tracks.length - 1) {
                            e.preventDefault();
                            e.stopPropagation();
                            reorderAction(index, index + 1);
                            focusGripAt(index + 1);
                          }
                        }}
                      >
                        <Icon name="grip" className="nr-icon is-sm" />
                      </button>
                    )}

                    <button
                      type="button"
                      className="queue-song"
                      disabled={isInterlude}
                      onClick={() =>
                        !isMixed && track.provider === 'netease'
                          ? setSelectedTrack({
                              provider: track.provider,
                              id: track.id,
                              accountId: track.accountId,
                            })
                          : play(track, { ...activeQueue, index })
                      }
                      onDoubleClick={() => {
                        if (!isMixed && track.provider === 'netease') play(track, { ...activeQueue, index });
                      }}
                      onKeyDown={e => {
                        if (!isMixed && track.provider === 'netease' && e.key === 'Enter') {
                          e.preventDefault();
                          play(track, { ...activeQueue, index });
                        }
                      }}
                      aria-current={current ? 'true' : undefined}
                    >
                      <span className="nr-queue-title-line">
                        <span>
                          {index + 1}. {track.name}
                        </span>
                        {isMixed && <SourceTag provider={track.provider} />}
                      </span>
                      <small>{artist(track)}</small>
                    </button>

                    {!isFm && (
                      <div className="nr-queue-actions">
                        {!isInterlude && currentIndex >= 0 && (
                          <button
                            type="button"
                            className="nr-row-act nr-stop-btn"
                            disabled={pendingPlay}
                            aria-pressed={marked}
                            aria-label={(marked ? '取消收台：' : '播到这里收台：') + track.name}
                            title={marked ? '取消收台' : index < currentIndex
                              ? '按顺序绕回，播到这里收台（替代睡眠定时）'
                              : '按顺序播到这里收台（替代睡眠定时）'}
                            onClick={() => stopAfter(activeQueue, index)}
                          >
                            <Icon name="moon" />
                          </button>
                        )}
                        {playNextTarget >= 0 && (
                          <button
                            type="button"
                            className="nr-row-act nr-play-next-btn"
                            disabled={pendingPlay}
                            aria-disabled={pendingPlay}
                            aria-label={`将 ${track.name} 设为下一首播放`}
                            title="下一首播放"
                            onClick={() => reorderAction(index, playNextTarget)}
                          >
                            <Icon name="playNext" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="nr-remove-btn"
                          disabled={pendingPlay}
                          aria-disabled={pendingPlay}
                          onClick={() => removeAction?.(index)}
                          aria-label={(current ? '移除并停止 ' : '移除 ') + track.name}
                        >
                          {current ? '移除并停止' : '移除'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              </div>
            </div>

            {isFm ? (
              <p className="nr-queue-foot">私人 FM 队列不可编辑，由推荐流管理。</p>
            ) : confirmClear ? (
              <div
                className="lw-confirm"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="clear-queue-title"
              >
                <p id="clear-queue-title">
                  {isInterlude ? '停止插播并取消返回？原队列会保留。' : isMixed
                    ? '确定清空当前跨源混合队列？正在播放的歌曲会停止。'
                    : `确定清空${providerLabel(activeProvider)}队列？${song?.provider === activeProvider ? '当前歌曲会停止。' : ''}`}
                </p>
                <div className="nr-confirm-actions">
                  <button
                    type="button"
                    className="nr-danger-btn"
                    disabled={pendingPlay}
                    onClick={() => removeAction?.(null, true)}
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    className="nr-soft-btn"
                    data-cancel=""
                    onClick={() => setConfirmClear(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="lw-clear-queue nr-soft-btn"
                disabled={pendingPlay}
                aria-disabled={pendingPlay}
                onClick={() => setConfirmClear(true)}
              >
                清空队列
              </button>
            )}
          </>
        ) : (
          <p className="nr-queue-empty">队列为空，选择歌曲后会显示在这里。</p>
        )}
      </div>

      {dragUi && dragUi.track && (
        <div
          ref={ghostRef}
          className="nr-queue-drag-ghost"
          aria-hidden="true"
          style={{
            left: `${dragUi.left}px`,
            width: `${dragUi.width}px`,
            height: `${dragUi.height}px`,
            transform: `translate3d(0, ${dragRef.current?.top ?? dragUi.initialTop}px, 0)`,
          }}
        >
          <span className="nr-queue-grip">
            <Icon name="grip" className="nr-icon is-sm" />
          </span>
          <div className="queue-song">
            <span className="nr-queue-title-line">
              <span>
                {dragUi.fromIndex + 1}. {dragUi.track.name}
              </span>
              {isMixed && <SourceTag provider={dragUi.track.provider} />}
            </span>
            <small>{artist(dragUi.track)}</small>
          </div>
          <span className="nr-drag-ghost-badge">
            {dragUi.targetIndex === dragUi.fromIndex
              ? `第 ${dragUi.fromIndex + 1} 位`
              : `→ 第 ${dragUi.targetIndex + 1} 位`}
          </span>
        </div>
      )}
    </div>
  );
});

export const QqAuthDialog = memo(function QqAuthDialog({ open, busy, message, onComplete, onCancel }) {
  const present = usePanelPresence(open);
  if (!present) return null;
  return (
    <div className="overlay nr-auth-overlay" inert={!open}>
      <div
        className="dialog qq-auth-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qq-auth-heading"
      >
        <h2 id="qq-auth-heading">登录 QQ 音乐</h2>
        <p>用手机 QQ 或微信扫码，确认后窗口自动关闭。</p>
        <div className="nr-dialog-actions">
          <button type="button" className="nr-primary-btn" disabled={busy} onClick={onComplete}>
            检查登录状态
          </button>
          <button type="button" className="nr-soft-btn" onClick={onCancel}>
            取消
          </button>
        </div>
        {message && (
          <p className="nr-dialog-status" role="status">
            {message}
          </p>
        )}
      </div>
    </div>
  );
});

export const CloseBehaviorDialog = memo(function CloseBehaviorDialog({
  closeDialog,
  closeBusy,
  trayAvailable,
  closeError,
  onChoose,
  onCancel,
}) {
  if (!closeDialog) return null;
  return (
    <div className="overlay">
      <div
        className="dialog lw-close-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lw-close-heading"
      >
        <h2 id="lw-close-heading">关闭窗口时</h2>
        <p>选择以后点击关闭按钮的行为，可在右上角「设置 → 常规与数据」中随时修改。</p>
        <div className="nr-close-options">
          <div className="nr-close-opt">
            <button
              type="button"
              className="nr-primary-btn"
              disabled={closeBusy || !trayAvailable}
              onClick={() => onChoose('background')}
            >
              后台运行
            </button>
            <small>
              {trayAvailable
                ? '音乐继续播放，可从系统托盘打开或退出。'
                : '系统托盘不可用，暂不能后台运行。'}
            </small>
          </div>
          <div className="nr-close-opt">
            <button
              type="button"
              className="nr-soft-btn"
              disabled={closeBusy}
              onClick={() => onChoose('exit')}
            >
              完全退出
            </button>
            <small>关闭应用并停止播放。</small>
          </div>
        </div>
        {closeError && (
          <p className="nr-dialog-error" role="alert">
            {closeError}
          </p>
        )}
        <button
          type="button"
          className="nr-ghost-btn"
          data-close-cancel=""
          disabled={closeBusy}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </div>
  );
});

export const QrDialog = memo(function QrDialog({ qr, onClose }) {
  if (!qr) return null;
  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="dialog qr-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-heading"
        onClick={e => e.stopPropagation()}
      >
        <button type="button" className="close nr-close-btn" onClick={onClose} aria-label="关闭">
          <Icon name="close" />
        </button>
        <h2 id="qr-heading">登录{qr.provider === 'netease' ? '网易云音乐' : 'QQ 音乐'}</h2>
        <p>使用{qr.provider === 'netease' ? '网易云音乐' : 'QQ'} App 扫码并确认</p>
        {qr.image && (
          <div className="nr-qr-frame">
            <img src={qr.image} alt="登录二维码" />
          </div>
        )}
        <small>登录信息由本机安全保存</small>
      </div>
    </div>
  );
});

export const PlaylistPickerDialog = memo(function PlaylistPickerDialog({
  track,
  playlists,
  customPlaylists = [],
  canNeteaseCollect = false,
  busyId,
  error,
  onSelect,
  onSelectCustom,
  onCreateAndSelectCustom,
  onClose,
}) {
  const [newName, setNewName] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (!track) return;
    setNewName('');
    setLocalError('');
  }, [track]);

  if (!track) return null;

  const batch = Array.isArray(track);
  const trackKey = batch ? '' : customTrackKey(track);
  const showNeteaseSection = canNeteaseCollect &&
    (batch ? track.length > 0 && track.every(item => item.provider === 'netease') : track.provider === 'netease');
  const neteaseLimitReached = batch && track.length > 200;

  const handleCreateCustom = e => {
    e.preventDefault();
    const res = onCreateAndSelectCustom?.(newName, track);
    if (res?.error) {
      setLocalError(res.error);
      return;
    }
    setLocalError('');
    setNewName('');
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="dialog nr-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="picker-heading"
        onClick={e => e.stopPropagation()}
      >
        <div className="queue-header">
          <h2 id="picker-heading">{batch ? '批量加入歌单' : '收藏到歌单'}</h2>
          <button
            type="button"
            className="nr-close-btn"
            aria-label="关闭收藏弹窗"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </div>
        <p className="nr-picker-track">
          {batch
            ? <b>已选 {track.length} 首歌曲</b>
            : <><SourceTag provider={track.provider} /> <b>{track.name}</b> · {artist(track) || '未知歌手'}</>}
        </p>
        {(error || localError) && (
          <p className="nr-dialog-error" role="alert">
            {localError || error}
          </p>
        )}

        <div className="nr-picker-section">
          <div className="nr-picker-sec-head">
            <span>本机跨源歌单</span>
            <small>保存在本机 · 不回写原平台</small>
          </div>
          <form className="nr-custom-picker-create" onSubmit={handleCreateCustom}>
            <input
              type="text"
              className="nr-custom-side-input"
              maxLength={40}
              value={newName}
              placeholder="新建本机歌单并加入…"
              aria-label="新建本机歌单并加入"
              onChange={e => {
                setNewName(e.target.value);
                if (localError) setLocalError('');
              }}
            />
            <button type="submit" className="nr-soft-btn" disabled={batch && busyId != null}>
              新建并加入
            </button>
          </form>
          {customPlaylists.length ? (
            <div className="nr-picker-list is-compact">
              {customPlaylists.map(pl => {
                const alreadyIn = Boolean(
                  trackKey && pl.tracks.some(item => customTrackKey(item) === trackKey)
                );
                return (
                  <button
                    key={pl.id}
                    type="button"
                    className="nr-custom-picker-item"
                    disabled={alreadyIn || busyId != null}
                    onClick={() => onSelectCustom?.(pl.id, track)}
                  >
                    <span className="nr-custom-picker-ico" aria-hidden="true">
                      <Icon name="collection" className="nr-icon is-sm" />
                    </span>
                    <span className="nr-picker-copy">
                      <b>{pl.name}</b>
                      <small>{pl.tracks.length} 首 · 本机跨源</small>
                    </span>
                    <span className="nr-picker-state">{alreadyIn ? '已在歌单' : '加入本机'}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="nr-queue-empty">还没有本机歌单，可在上方直接新建并加入。</p>
          )}
        </div>

        {showNeteaseSection && (
          <div className="nr-picker-section">
            <div className="nr-picker-sec-head">
              <span>{batch ? '网易云自建歌单' : '网易云线上歌单'}</span>
              <small>{neteaseLimitReached ? '网易云每次最多加入 200 首' : '同步至你的网易云账号'}</small>
            </div>
            {playlists.length ? (
              <div className="nr-picker-list is-compact">
                {playlists.map(pl => {
                  const busy = String(busyId ?? '') === String(pl.id);
                  return (
                    <button
                      key={pl.id}
                      type="button"
                      className="nr-picker-item"
                      disabled={busyId != null || neteaseLimitReached}
                      onClick={() => onSelect(pl)}
                    >
                      <PlaylistCover className="nr-picker-thumb" url={pl.coverImgUrl} />
                      <span className="nr-picker-copy">
                        <b>{pl.name}</b>
                        <small>{pl.trackCount ?? '——'} 首</small>
                      </span>
                      <span className="nr-picker-state">{busy ? '收藏中…' : '加入'}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="nr-queue-empty">暂无可编辑的自建歌单。</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
});

export const GlobalShortcutsDialog = memo(function GlobalShortcutsDialog({
  open,
  status,
  busy,
  error,
  onToggleEnabled,
  onSaveBindings,
  onClose,
}) {
  const activeBindings = { ...DEFAULT_SHORTCUT_BINDINGS, ...(status?.bindings || {}) };
  const [draftBindings, setDraftBindings] = useState(activeBindings);

  useEffect(() => {
    if (!open) return;
    setDraftBindings({ ...DEFAULT_SHORTCUT_BINDINGS, ...(status?.bindings || {}) });
  }, [open, status?.bindings]);

  if (!open) return null;

  const duplicateActions = findDuplicateShortcutActions(draftBindings);
  const textSelectionWarning = hasTextSelectionShortcutWarning(draftBindings);
  const dirty = SHORTCUT_ACTIONS.some(a => draftBindings[a.id] !== activeBindings[a.id]);
  const isDefault = SHORTCUT_ACTIONS.every(a => draftBindings[a.id] === a.defaultKey);

  const updateKeyPart = (actionId, part, value) => {
    setDraftBindings(prev => {
      const parsed = parseShortcutBinding(prev[actionId]);
      const nextModifier = part === 'modifier' ? value : parsed.modifier;
      const nextKey = part === 'key' ? value : parsed.key;
      return { ...prev, [actionId]: formatShortcutBinding(nextModifier, nextKey) };
    });
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="dialog nr-shortcuts-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-heading"
        onClick={e => e.stopPropagation()}
      >
        <div className="queue-header">
          <h2 id="shortcuts-heading" className="nr-shortcuts-title">
            <Icon name="keyboard" className="nr-icon" />
            全局快捷键
          </h2>
          <button
            type="button"
            className="nr-close-btn"
            aria-label="关闭全局快捷键设置"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="nr-shortcut-master">
          <div className="nr-shortcut-master-copy">
            <strong>系统级热键响应</strong>
            <small>
              开启后在后台或托盘也可使用；支持 Ctrl+Alt 或 Ctrl+Shift 加方向键、Space、A–Z 或 F1–F11。
            </small>
          </div>
          <button
            type="button"
            className={'nr-shortcut-toggle' + (status?.enabled ? ' is-on' : '')}
            aria-pressed={Boolean(status?.enabled)}
            disabled={busy || duplicateActions.size > 0}
            onClick={() => onToggleEnabled(!status?.enabled, draftBindings)}
          >
            {status?.enabled ? '已开启' : '已关闭'}
          </button>
        </div>

        {(error || duplicateActions.size > 0) && (
          <p className="nr-dialog-error" role="alert">
            {duplicateActions.size > 0
              ? '存在重复的快捷键组合，请调整后再保存或开启。'
              : `${error} · 请更换被占用的按键后重试。`}
          </p>
        )}

        {textSelectionWarning && (
          <p className="nr-shortcut-hint" role="status">
            提示：Ctrl+Shift+左右方向键在文本编辑软件中常用于选中文字，如影响日常打字建议改用 Ctrl+Alt。
          </p>
        )}

        <div className="nr-shortcut-rows">
          {SHORTCUT_ACTIONS.map(action => {
            const { modifier, key } = parseShortcutBinding(draftBindings[action.id]);
            const isDup = duplicateActions.has(action.id);
            return (
              <div
                key={action.id}
                className={'nr-shortcut-row' + (isDup ? ' is-conflict' : '')}
              >
                <span className="nr-shortcut-name">
                  {action.label}
                  {isDup && <em className="nr-shortcut-dup">重复</em>}
                </span>
                <div className="nr-shortcut-pickers">
                  <select
                    className="nr-shortcut-select"
                    aria-label={`${action.label} 修饰键`}
                    value={modifier}
                    disabled={busy}
                    onChange={e => updateKeyPart(action.id, 'modifier', e.target.value)}
                  >
                    {SHORTCUT_MODIFIERS.map(mod => (
                      <option key={mod} value={mod}>
                        {mod}
                      </option>
                    ))}
                  </select>
                  <span className="nr-shortcut-plus" aria-hidden="true">+</span>
                  <select
                    className="nr-shortcut-select is-key"
                    aria-label={`${action.label} 主键`}
                    value={key}
                    disabled={busy}
                    onChange={e => updateKeyPart(action.id, 'key', e.target.value)}
                  >
                    {SHORTCUT_KEY_GROUPS.map(group => (
                      <optgroup key={group.label} label={group.label}>
                        {group.items.map(item => (
                          <option key={item.value} value={item.value}>
                            {item.label}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
              </div>
            );
          })}
        </div>

        <div className="nr-shortcuts-foot">
          <div className="nr-shortcuts-foot-left">
            <button
              type="button"
              className="nr-ghost-btn"
              disabled={busy || isDefault}
              onClick={() => setDraftBindings({ ...DEFAULT_SHORTCUT_BINDINGS })}
            >
              恢复默认
            </button>
          </div>
          <div className="nr-dialog-actions">
            <button type="button" className="nr-soft-btn" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="nr-primary-btn"
              disabled={busy || duplicateActions.size > 0 || !dirty}
              onClick={() => onSaveBindings(draftBindings)}
            >
              {busy ? '保存中…' : '保存快捷键'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});

function UpdateRecord({ ready, downloading }) {
  const [spinning, setSpinning] = useState(false);
  const reflect = event => {
    const key = event.currentTarget;
    const rect = key.getBoundingClientRect();
    key.style.setProperty('--spot-x', `${event.clientX - rect.left}px`);
    key.style.setProperty('--spot-y', `${event.clientY - rect.top}px`);
  };
  return (
    <div className="notice-record" data-spinning={spinning}>
      <button
        type="button"
        aria-label="唱片动画"
        title="切换唱片动画"
        aria-pressed={spinning}
        onClick={() => setSpinning(value => !value)}
        onPointerMove={reflect}
      >
        <Icon name={ready ? 'checkCircle' : downloading ? 'download' : 'play'} />
      </button>
      <span aria-hidden="true">✦</span>
    </div>
  );
}

export const AppUpdateDialog = memo(function AppUpdateDialog({
  open,
  config,
  state,
  busy,
  onCheck,
  onDownload,
  onInstall,
  onSkipVersion,
  onOpenSettings,
  onSwitchSourceAndRetry,
  onExit,
  onClose,
}) {
  const focusButton = useRef(null);
  // When a phase change removes the focused action, keep Tab inside the dialog.
  useLayoutEffect(() => {
    if (open && document.activeElement === document.body) {
      focusButton.current?.focus({ preventScroll: true });
    }
  }, [open, state?.phase]);

  if (!open) return null;

  const phase = state?.phase || 'idle';
  const info = state?.info || null;
  const progress = state?.progress || null;
  const currentVersion = (info?.currentVersion || config?.currentVersion || FALLBACK_APP_VERSION).replace(/^[vV]/, '');
  const required = config?.requiredVersion;
  const channel = required ? 'stable' : normalizeUpdateChannel(config?.channel);
  const channelLabel = formatUpdateChannelLabel(channel);
  const source = config?.source === 'mirror' ? 'mirror' : 'github';
  const altSource = source === 'github' ? 'mirror' : 'github';
  const altLabel = altSource === 'mirror' ? '国内加速镜像' : 'GitHub 直连';
  const pubkeyConfigured = Boolean(config?.pubkeyConfigured);
  const isDownloading = phase === 'downloading';
  const isChecking = phase === 'checking';
  const isReady = phase === 'ready';
  const isAvailable = phase === 'available' && Boolean(info?.version);
  const hasRelease = isAvailable || isDownloading || isReady;
  const version = (info?.version || currentVersion).replace(/^[vV]/, '');
  const published = info?.pubDate?.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
  const noteLines = hasRelease ? parseReleaseNotes(info?.notes) : [];
  // RELEASE_NOTES.md normally starts with the same version as the dialog title.
  const first = noteLines[0];
  if (first?.type === 'heading' && first.text.replace(/^Vesper\s+v?/i, '') === version) {
    noteLines.shift();
  }
  const percent = isReady ? 100 : Number.isFinite(progress?.percent)
    ? Math.max(0, Math.min(100, Math.round(progress.percent)))
    : null;
  const downloadedText = formatBytes(progress?.downloadedBytes);
  const totalText = progress?.totalBytes ? formatBytes(progress.totalBytes) : '';
  const status = {
    checking: '正在检查更新',
    available: '发现新版本',
    downloading: '正在下载',
    ready: '下载完成',
    'up-to-date': '已是最新版本',
    error: '更新失败',
  }[phase] || '应用更新';

  return (
    <div className="overlay" onClick={required ? undefined : onClose}>
      <div
        className="dialog nr-update-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-update-heading"
        onClick={e => e.stopPropagation()}
      >
        <header className="notice-head">
          {!required && (
            <button ref={focusButton} type="button" className="nr-close-btn" aria-label="关闭应用更新弹窗" onClick={onClose}>
              <Icon name="close" />
            </button>
          )}
          <div className="notice-status" role="status">
            <Icon name={isReady || phase === 'up-to-date' ? 'checkCircle' : 'update'} />
            {required && isAvailable ? '必须更新' : status}
          </div>
          <h2 id="app-update-heading">Vesper v{version}</h2>
          <p className="notice-meta">
            {hasRelease && <span>当前 v{currentVersion}</span>}
            <span>{channelLabel}</span>
          </p>
          <UpdateRecord ready={isReady} downloading={isDownloading} />
        </header>

        {hasRelease && (
          <section className="notice-body" aria-label="更新说明" tabIndex={0}>
            <div className="notice-summary">
              <h3>本次更新</h3>
              {published && <time dateTime={published}>{published}</time>}
            </div>
            {noteLines.length === 0 && <p>此版本未附更新说明。</p>}
            {noteLines.map((row, idx) =>
              row.type === 'heading' ? (
                <h4 key={idx}>{row.text}</h4>
              ) : row.type === 'item' ? (
                <p className="notice-item" key={idx}><Icon name="vesper" />{row.text}</p>
              ) : (
                <p key={idx}>{row.text}</p>
              )
            )}
          </section>
        )}

        {(isDownloading || isReady) && (
          <div className="nr-update-progress">
            <div className="nr-update-progress-head">
              <span>{isReady ? '安装包已通过签名验证' : '正在下载安装包'}</span>
              <span className="nr-update-progress-num">
                {totalText ? `${downloadedText} / ${totalText}` : downloadedText}
                {percent != null && ` · ${percent}%`}
              </span>
            </div>
            <div className="nr-update-bar" role="progressbar" aria-label="下载进度" aria-valuenow={percent ?? undefined}>
              <span
                className={'nr-update-bar-fill' + (isReady ? ' is-ready' : '')}
                style={{ width: `${percent ?? 0}%` }}
              />
            </div>
          </div>
        )}

        {state?.error && (
          <div className="nr-update-error-box" role="alert">
            <p className="nr-dialog-error">{state.error}</p>
            {(required || isSwitchableSourceError(state.errorCode)) && !isReady && (
              <button
                type="button"
                className="nr-soft-btn nr-update-retry-alt"
                disabled={busy || isChecking || isDownloading}
                onClick={() => onSwitchSourceAndRetry?.(altSource)}
              >
                {`切换至${altLabel}并重试`}
              </button>
            )}
          </div>
        )}

        <footer className="notice-foot">
          <div className="notice-hint">
            {required ? `必须更新到 v${required} 或更高版本才能继续使用。` : (
              <>
                <button type="button" onClick={onOpenSettings} title="在设置中管理下载线路与自动检查">
                  <Icon name="settings" />{source === 'mirror' ? '国内加速镜像' : 'GitHub 直连'}
                </button>
                {isAvailable && '下载完成后再确认重启'}
                {isReady && '重启会中断播放，可稍后安装'}
                {isDownloading && '关闭窗口不影响下载'}
              </>
            )}
            {!pubkeyConfigured && '此构建未配置更新签名公钥'}
          </div>
          <div className="notice-actions">
            {required && <button type="button" className="nr-soft-btn" disabled={busy} onClick={onExit}>退出 Vesper</button>}
            {isReady ? (
              <>
                {!required && <button type="button" className="nr-soft-btn" disabled={busy} onClick={onClose}>稍后重启</button>}
                <button ref={required ? focusButton : null} type="button" className="nr-primary-btn" disabled={busy} onClick={onInstall}>
                  {busy ? '正在安装…' : '重启并安装'}
                </button>
              </>
            ) : isDownloading ? (
              !required && <button type="button" className="nr-soft-btn" onClick={onClose}>后台继续</button>
            ) : isAvailable ? (
              <>
                {!required && <button type="button" className="nr-ghost-btn" disabled={busy} onClick={() => onSkipVersion(info.version)}>
                  跳过此版本
                </button>}
                {!required && <button type="button" className="nr-soft-btn" disabled={busy} onClick={onClose}>稍后再说</button>}
                <button ref={required ? focusButton : null} type="button" className="nr-primary-btn" disabled={busy} onClick={onDownload}>
                  <Icon name="download" />下载更新
                </button>
              </>
            ) : (
              <>
                {!required && <button type="button" className="nr-soft-btn" onClick={onClose}>关闭</button>}
                <button ref={required ? focusButton : null} type="button" className="nr-primary-btn" disabled={busy || isChecking || !pubkeyConfigured} onClick={onCheck}>
                  {isChecking ? '检查中…' : '检查更新'}
                </button>
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
});
