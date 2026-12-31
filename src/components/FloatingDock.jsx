import { usePanelPresence } from '../hooks/useUiTiming.js';
import { PLAYBACK_RATES, SLEEP_OPTIONS } from '../audio-prefs.js';
import React, { memo, useEffect, useRef, useState } from 'react';
import '../styles/queue-plans.css';
import { time, artist, providerLabel, NETEASE_QUALITIES, QQ_QUALITIES, QUALITY_LABELS, formatBitrate } from '../utils/format.js';
import { SongArtwork, SourceTag, PlayButton } from './Artwork.jsx';
import { PlaybackProgress } from './PlaybackProgress.jsx';
import { Icon } from './Icons.jsx';

const MODE_LABELS = {
  sequential: '顺序播放',
  'list-loop': '列表循环',
  'repeat-one': '单曲循环',
  shuffle: '随机播放',
};

const MODE_ICONS = {
  sequential: 'modeSequential',
  'list-loop': 'modeLoop',
  'repeat-one': 'modeRepeatOne',
  shuffle: 'modeShuffle',
};

export const FloatingDock = memo(function FloatingDock({
  view,
  song,
  playing,
  buffering,
  pending,
  activeProvider,
  audio,
  lyrics,
  restoredProgress,
  onSeek,
  onSeekEnd,
  skipTrack,
  skipNotice,
  stopPlan,
  cancelStop,
  interlude,
  onReturn,
  togglePlayback,
  mode,
  onCycleMode,
  muted,
  volume,
  onToggleMute,
  onVolumeAdjust,
  onVolumeChange,
  onVolumeCommit,
  onOpenQueue,
  onToggleStage,
  playbackRate,
  onChangeRate,
  sleepMode,
  sleepLabel,
  onSelectSleep,
  canSelectQuality,
  neteaseQuality,
  onChangeQuality,
  canSelectQqQuality,
  qqQuality,
  onChangeQqQuality,
  onReloadWithQuality,
  playingQueue,
  queueCount,
  trackQuality,
  neteaseSignedIn,
  canLike,
  canTrashFm,
  isLiked,
  likeBusy,
  fmTrashBusy,
  onToggleLike,
  onTrashFm,
  canDesktopLyric,
  desktopLyricEnabled,
  desktopLyricLocked,
  desktopLyricBusy,
  onToggleDesktopLyric,
  onToggleDesktopLyricLock,
}) {
  const [openPopover, setOpenPopover] = useState(false);
  const volumeControl = useRef(null);
  const reflection = useRef(null);
  const moveReflection = event => {
    if (event.pointerType === 'touch' || document.documentElement.dataset.inactive !== 'false') return;
    // The dock is centered in both views. Only move this small layer, with no layout measurement.
    const offset = event.clientX - window.innerWidth / 2;
    reflection.current.style.transform = 'translateX(' + offset + 'px)';
  };

  useEffect(() => {
    const control = volumeControl.current;
    const handleWheel = event => {
      if (!event.deltaY || event.ctrlKey) return;
      event.preventDefault();
      onVolumeAdjust(event.deltaY < 0 ? 0.02 : -0.02);
    };
    control.addEventListener('wheel', handleWheel, { passive: false });
    return () => control.removeEventListener('wheel', handleWheel);
  }, [onVolumeAdjust]);

  const optionsButton = useRef(null);
  const present = usePanelPresence(openPopover);
  const optionsPanel = useRef(null);

  useEffect(() => setOpenPopover(false), [view]);

  useEffect(() => {
    if (!openPopover) return;
    const outside = e => {
      if (!optionsPanel.current?.contains(e.target) && !optionsButton.current?.contains(e.target)) {
        setOpenPopover(false);
      }
    };
    const onKey = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpenPopover(false);
        optionsButton.current?.focus();
      }
    };
    optionsPanel.current.querySelector('button')?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [openPopover]);

  const modeText = MODE_LABELS[mode] || '顺序播放';
  const showNeteaseActions = neteaseSignedIn && song?.provider === 'netease';
  const qualityProvider =
    song?.provider === 'netease' || song?.provider === 'qqmusic'
      ? song.provider
      : activeProvider === 'netease' || activeProvider === 'qqmusic'
        ? activeProvider
        : null;
  const isQqQuality = qualityProvider === 'qqmusic';
  const selectedQuality = isQqQuality ? qqQuality : neteaseQuality;
  const qualityOptions = isQqQuality ? QQ_QUALITIES : NETEASE_QUALITIES;
  const handleChangeQuality = isQqQuality ? onChangeQqQuality : onChangeQuality;
  const qualityProviderLabel = isQqQuality ? 'QQ 音乐' : '网易云';
  const qualityText =
    song?.provider === qualityProvider && trackQuality?.level
      ? QUALITY_LABELS[trackQuality.level] || trackQuality.level
      : QUALITY_LABELS[selectedQuality] || '标准';
  const bitrateText =
    song?.provider === qualityProvider && trackQuality?.br ? formatBitrate(trackQuality.br) : '';
  const showQualityChip =
    (qualityProvider === 'netease' && canSelectQuality) ||
    (qualityProvider === 'qqmusic' && canSelectQqQuality);
  const canReloadQuality =
    showQualityChip &&
    song?.provider === qualityProvider &&
    trackQuality?.level &&
    trackQuality.level !== selectedQuality;
  const tempo = [playbackRate !== 1 && `${playbackRate}×`, sleepLabel].filter(Boolean).join(' · ');

  const inStage = view === 'stage';
  const back = interlude?.returnTo;
  const playbackStatus = (
    <div className="nr-playback-status" role="status">
      {skipNotice}
      {back && (
        <button type="button" disabled={pending} className="nr-return-song" onClick={onReturn}
          title={`返回《${back.song.name}》 ${time(back.position)}`}>
          <Icon name="interlude" className="nr-icon is-xs" />
          <span>插播 · 返回《{back.song.name}》</span>
          {time(back.position)}
        </button>
      )}
      {stopPlan && (
        <button type="button" className="nr-cancel-stop" onClick={cancelStop}
          aria-label={`取消收台：${stopPlan.name}`} title="取消收台">
          <Icon name="moon" className="nr-icon is-xs" />
          <span>顺序播到《{stopPlan.name}》收台</span>
          <Icon name="winClose" className="nr-icon is-xs" />
        </button>
      )}
    </div>
  );

  const currentTrackBlock = inStage ? (
    <div className="current nr-stage-summary">
      <b>{interlude ? '临时插播' : playingQueue?.type === 'fm' ? '私人 FM'
        : playingQueue?.type === 'custom' ? '混合队列' : song ? providerLabel(song.provider) : '等待播放'}</b>
      {song && playingQueue?.index >= 0 && <span>{playingQueue.index + 1} / {playingQueue.tracks.length}</span>}
    </div>
  ) : (
    <div className="current">
      <button
        type="button"
        className="nr-current-trigger"
        aria-label={song ? `打开 ${song.name} 的播放舞台与歌词` : '打开播放舞台与歌词'}
        title={song ? '点击展开正在播放与歌词' : undefined}
        disabled={!song}
        onClick={onToggleStage}
      >
        <span className="nr-cover-wrap">
          <SongArtwork song={song} size={100} className="cover" />
          <span className="nr-cover-hint" aria-hidden="true">
            <Icon name="lyrics" className="nr-icon is-xs" />
          </span>
        </span>
        <span className="nr-current-copy" key={song ? song.provider + song.id : "empty"}>
          <b title={song?.name || ''}>{song?.name || '还没有播放歌曲'}</b>
          {song && (
            <small>
                <SourceTag provider={song.provider} browsing={activeProvider} /> · {artist(song)}
            </small>
          )}
        </span>
      </button>
      {showNeteaseActions && canLike && (
        <div className="nr-dock-track-actions">
          <button
            type="button"
            className={'lw-icon-btn tool nr-heart-btn' + (isLiked ? ' is-liked' : '')}
            aria-label={isLiked ? '取消喜欢' : '喜欢当前歌曲'}
            aria-pressed={isLiked}
            title={isLiked ? '取消喜欢' : '喜欢'}
            disabled={likeBusy}
            onClick={onToggleLike}
          >
            <Icon name={isLiked ? 'heartFill' : 'heart'} className="nr-icon is-sm" />
          </button>
          {canTrashFm && (
            <button
              type="button"
              className="lw-icon-btn tool nr-dislike-btn"
              aria-label="私人 FM 不喜欢并跳过"
              title="不喜欢并跳过"
              disabled={fmTrashBusy}
              onClick={onTrashFm}
            >
              <Icon name="dislike" className="nr-icon is-sm" />
            </button>
          )}
        </div>
      )}
    </div>
  );

  const progressBlock = (
    <PlaybackProgress
      variant={inStage ? 'stage' : 'bar'}
      audio={audio}
      lyrics={lyrics}
      restored={restoredProgress}
      onSeekEnd={onSeekEnd}
      onSeek={onSeek}
    />
  );

  const auxBlock = (
    <div className="footer-right">
      {!inStage && trackQuality?.isTrial && song?.provider === 'netease' && (
        <span className="nr-status-chip nr-trial-chip">试听</span>
      )}
      <button type="button" ref={optionsButton}
        className={'lw-icon-btn tool nr-tempo-btn' + (tempo || openPopover ? ' is-active' : '')}
        aria-label={tempo ? `播放选项 · ${tempo}` : '播放选项'}
        aria-expanded={openPopover} aria-haspopup="dialog"
        title={`播放选项 · 音质、倍速与睡眠定时${tempo ? ' · ' + tempo : ''}`}
        onClick={() => setOpenPopover(v => !v)}>
        <Icon name="sliders" />
        {tempo && <span className="nr-tempo-badge">{tempo}</span>}
      </button>
      <button
        type="button"
        className={'lw-icon-btn tool nr-mode-btn' + (mode !== 'sequential' ? ' is-nondefault' : '')}
        aria-label={'播放模式：' + modeText}
        disabled={!!stopPlan || !!interlude}
        title={stopPlan ? '收台前按顺序播放，取消收台可切换模式' :
          interlude ? '插播结束后可切换模式' : '播放模式：' + modeText}
        onClick={onCycleMode}
      >
        <Icon name={MODE_ICONS[mode] || 'modeSequential'} />
        <span className="sr-only">{modeText}</span>
        <span className="lw-dot" data-on={mode === 'sequential' ? 'false' : 'true'} aria-hidden="true" />
      </button>
      <div className="nr-volume" ref={volumeControl}>
        <button
          type="button"
          className="lw-icon-btn tool"
          aria-label={muted ? '取消静音' : '静音'}
          title={muted ? '取消静音' : '静音'}
          onClick={onToggleMute}
        >
          <Icon name={muted || volume <= 0 ? 'mute' : volume < 0.5 ? 'volumeLow' : 'volume'} />
          <span className="sr-only">{muted ? '已静音' : '音量'}</span>
        </button>
        <div className="nr-volume-track">
          <input
            className="nr-volume-slider"
            aria-label="音量"
            type="range"
            min="0"
            max="1"
            step="0.01"
            style={{ '--nr-v': `${muted ? 0 : volume * 100}%` }}
            value={volume}
            onKeyDown={e => {
              if (e.ctrlKey || e.metaKey || e.altKey) return;
              if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
                e.preventDefault();
                onVolumeAdjust(0.05);
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
                e.preventDefault();
                onVolumeAdjust(-0.05);
              }
            }}
            onChange={e => onVolumeChange(Number(e.target.value))}
            onPointerUp={onVolumeCommit}
          />
        </div>
      </div>
      <button
        type="button"
        className="lw-icon-btn tool nr-queue-chip"
        aria-label="打开播放队列"
        title="播放队列"
        onClick={onOpenQueue}
      >
        <Icon name="queue" />
        {queueCount > 0 && <span className="nr-queue-num" aria-hidden="true">{queueCount}</span>}
      </button>
      {canDesktopLyric && (
        <button
          type="button"
          className={'lw-icon-btn tool nr-dlyric-btn' + (desktopLyricEnabled ? ' is-active' : '')}
          aria-label={desktopLyricEnabled ? '关闭桌面歌词' : '开启桌面歌词'}
          aria-pressed={desktopLyricEnabled}
          title={
            desktopLyricEnabled
              ? desktopLyricLocked
                ? '桌面歌词已开启（已锁定穿透）'
                : '关闭桌面歌词'
              : '开启桌面歌词'
          }
          disabled={desktopLyricBusy}
          onClick={onToggleDesktopLyric}
        >
          <Icon name="desktopLyric" />
          <span
            className="lw-dot"
            data-on={desktopLyricEnabled ? 'true' : 'false'}
            aria-hidden="true"
          />
        </button>
      )}
      {canDesktopLyric && desktopLyricEnabled && desktopLyricLocked && (
        <button
          type="button"
          className="lw-icon-btn tool nr-dlyric-unlock is-active"
          aria-label="解除桌面歌词锁定"
          title="桌面歌词已锁定穿透，点击解除锁定"
          disabled={desktopLyricBusy}
          onClick={onToggleDesktopLyricLock}
        >
          <Icon name="lock" className="nr-icon is-sm" />
        </button>
      )}
    </div>
  );

  const popoverNode = present && (
    <div
      ref={optionsPanel} inert={!openPopover}
      className="nr-mini-popover"
      role="dialog"
      aria-label="播放选项"
    >
      {showQualityChip && (
        <div className="nr-more-group">
          <div className="nr-more-label-row">
            <span className="nr-more-label">{qualityProviderLabel}默认音质</span>
            {song?.provider === qualityProvider && trackQuality?.level && (
              <span className="nr-more-sub">
                当前播放：{qualityText}{bitrateText && ` · ${bitrateText}`}
              </span>
            )}
          </div>
          <div className="nr-seg-pills" role="group" aria-label={`${qualityProviderLabel}音质`}>
            {qualityOptions.map(q => (
              <button
                key={q.id}
                type="button"
                className={'nr-seg-btn' + (selectedQuality === q.id ? ' is-on' : '')}
                aria-pressed={selectedQuality === q.id}
                onClick={() => handleChangeQuality?.(q.id)}
              >
                {q.label}
              </button>
            ))}
          </div>
          {canReloadQuality && (
            <button
              type="button"
              className="nr-more-reload"
              onClick={() => {
                setOpenPopover(false);
                optionsButton.current?.focus();
                onReloadWithQuality?.();
              }}
            >
              按当前音质重载本首
            </button>
          )}
        </div>
      )}

      <div className="nr-more-group">
        <span className="nr-more-label">播放倍速</span>
        <div className="nr-seg-pills" role="group" aria-label="播放倍速">
          {PLAYBACK_RATES.map(r => (
            <button
              key={r}
              type="button"
              className={'nr-seg-btn' + (playbackRate === r ? ' is-on' : '')}
              aria-pressed={playbackRate === r}
              onClick={() => onChangeRate(r)}
            >
              {r}×
            </button>
          ))}
        </div>
      </div>
      <div className="nr-more-group">
        <span className="nr-more-label">睡眠定时</span>
        {stopPlan && <span className="nr-more-sub">播到《{stopPlan.name}》收台，改定时将替换收台计划</span>}
        <div className="nr-seg-pills" role="group" aria-label="睡眠定时">
          {SLEEP_OPTIONS.map(opt => (
            <button
              key={opt.id}
              type="button"
              className={'nr-seg-btn' + (!stopPlan && sleepMode === opt.id ? ' is-on' : '')}
              aria-pressed={!stopPlan && sleepMode === opt.id}
              onClick={() => onSelectSleep(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return (
    <footer
      className={'nr-dock-shell' + (inStage ? ' lw-stage-controls is-stage' : '')}
      role={inStage ? 'region' : undefined}
      aria-label={inStage ? '舞台播放控制' : undefined}
    >
      {playbackStatus}
      {popoverNode}
      <div className="nr-dock-island" onPointerMove={moveReflection}>
        <span className="nr-dock-reflection" aria-hidden="true"><span ref={reflection} /></span>
        {currentTrackBlock}
        <div className="player">
          <div className="nr-transport-keys">
            <button
              type="button"
              className="lw-icon-btn transport is-prev"
              aria-label="上一首"
              title="上一首"
              onClick={() => skipTrack(-1)}
            >
              <Icon name="prev" />
            </button>
            <PlayButton
              playing={playing}
              buffering={buffering}
              pending={pending}
              onClick={togglePlayback}
              disabled={!song}
              size="md"
            />
            <button
              type="button"
              className="lw-icon-btn transport is-next"
              aria-label="下一首"
              title="下一首"
              onClick={() => skipTrack(1)}
            >
              <Icon name="next" />
            </button>
          </div>
          {progressBlock}
        </div>
        {auxBlock}
      </div>
    </footer>
  );
});
