import React, { memo, useMemo } from 'react';
import { useVisibleLyricIndex } from '../hooks/useVisibleLyricIndex.js';
import { artist, album, time, lyricalLines } from '../utils/format.js';
import { PlaylistCover, SongArtwork, SourceTag, InlineNotice } from './Artwork.jsx';
import { Icon } from './Icons.jsx';
import { SearchBox } from './SearchBox.jsx';
import { customTrackKey } from '../custom-playlists.js';

const SEARCH_TYPES = [
  { id: 1, label: '单曲' },
  { id: 10, label: '专辑' },
  { id: 100, label: '歌手' },
  { id: 1000, label: '歌单' },
];

export const SearchCategoryBar = memo(function SearchCategoryBar({ searchType, disabled, onSelectType }) {
  return (
    <div className="nr-search-tabs" role="group" aria-label="搜索分类">
      {SEARCH_TYPES.map(cat => (
        <button
          key={cat.id}
          type="button"
          className={'nr-search-tab' + (searchType === cat.id ? ' is-active' : '')}
          aria-pressed={searchType === cat.id}
          disabled={disabled}
          onClick={() => onSelectType(cat.id)}
        >
          {cat.label}
        </button>
      ))}
    </div>
  );
});

export const SearchCategoryResults = memo(function SearchCategoryResults({ searchType, items, onOpenPlaylist, onSearchKeyword }) {
  const isPlaylist = searchType === 1000;
  const isAlbum = searchType === 10;
  const isArtist = !isPlaylist && !isAlbum;
  const action = isPlaylist ? '打开歌单' : isAlbum ? '搜索专辑' : '搜索歌手';
  return (
    <div className={`lw-card-grid ${isArtist ? 'nr-artist-grid' : 'nr-search-grid'}`}>
      {items.map(item => {
        const cover = isPlaylist ? item.coverImgUrl : (isArtist && item.img1v1Url) || item.picUrl;
        let meta;
        if (isArtist) {
          meta = item.albumSize != null ? `${item.albumSize} 张专辑` : '网易云歌手';
        } else {
          const count = isPlaylist ? item.trackCount : item.size;
          const credit = isPlaylist
            ? item.creator?.nickname || '未知创建者'
            : item.artist?.name || (item.artists || []).map(a => a.name).join(' / ') || '未知歌手';
          meta = count != null ? `${credit} · ${count} 首` : credit;
        }
        return (
          <button
            key={item.id}
            type="button"
            className={'lw-card' + (isArtist ? ' nr-artist-card' : '')}
            title={item.name}
            aria-label={`${action}：${item.name}`}
            onClick={() => (isPlaylist ? onOpenPlaylist(item) : onSearchKeyword(item.name))}
          >
            <span className={'lw-card-cover' + (isArtist ? ' nr-artist-cover' : '')}>
              <PlaylistCover className="lw-card-img" url={cover} />
              {isPlaylist && (
                <span className="lw-card-play" aria-hidden="true"><Icon name="collection" /></span>
              )}
            </span>
            <b className="lw-card-name">{item.name}</b>
            <small className="lw-card-meta">{meta}</small>
          </button>
        );
      })}
    </div>
  );
});

function SongTableHeader() {
  return (
    <div className="row table-head" aria-hidden="true">
      <span>#</span>
      <span>歌曲</span>
      <span>歌手</span>
      <span>专辑</span>
      <span>时长</span>
    </div>
  );
}

export const SongList = memo(function SongList({
  songs,
  batchKeys,
  onSelectBatchTrack,
  ws,
  activeProvider,
  song,
  selectedTrack,
  playing,
  buffering,
  play,
  onInsert,
  setSelectedTrack,
  neteaseSignedIn,
  canLike,
  canCollect,
  canCollectCustom = false,
  canRemoveFromPlaylist,
  canRemoveCustom = false,
  showSourceTag = false,
  likedIds,
  likedBusyIds,
  removingTrackKey,
  onToggleLike,
  onOpenPlaylistPicker,
  onRemoveFromPlaylist,
  onRemoveFromCustom,
}) {
  const visibleSongs = songs;
  const batchMode = Boolean(batchKeys);
  const showNeteaseActions =
    activeProvider === 'netease' && neteaseSignedIn && (canLike || canCollect || canRemoveFromPlaylist);
  return (
    <div className="table">
      <SongTableHeader />
      {visibleSongs.map((s, i) => {
        const artistName = artist(s);
        const albumName = album(s).name;
        const isPlayingRow =
          song?.id === s.id && song?.provider === s.provider && song?.accountId === s.accountId;
        const isPickedRow =
          selectedTrack?.provider === s.provider &&
          selectedTrack?.id === s.id &&
          selectedTrack?.accountId === s.accountId;
        const numericId = Number(s.id);
        const isLiked = s.provider === 'netease' && likedIds?.has(numericId);
        const likeBusy = s.provider === 'netease' && likedBusyIds?.has(numericId);
        const removeKey = ws?.qqPlaylist ? `${ws.qqPlaylist.id}:${s.id}` : '';
        const isRemoving = !!removingTrackKey && removingTrackKey === removeKey;
        const isBatchSelected = batchKeys?.has(customTrackKey(s));
        const hasNeteaseRowBtn = showNeteaseActions && s.provider === 'netease';
        const hasCustomRowBtn = canCollectCustom || canRemoveCustom;
        const hasRowActions = !batchMode && (hasNeteaseRowBtn || hasCustomRowBtn);
        const clickPlaysDirectly = showSourceTag || s.provider !== 'netease';
        return (
          <div
            className={
              'nr-song-row-wrap' +
              (batchMode
                ? isBatchSelected ? ' is-batch-selected' : ''
                : isPlayingRow ? ' is-selected' : isPickedRow ? ' is-picked' : '') +
              (hasRowActions ? ' has-actions' : '')
            }
            key={`${s.provider || activeProvider}-${s.id}-${i}`}
          >
            <button
              type="button"
              className={'row song ' + (batchMode ? '' : isPlayingRow ? 'selected' : isPickedRow ? 'picked' : '')}
              role={batchMode ? 'checkbox' : undefined}
              aria-checked={isBatchSelected}
              aria-label={batchMode ? s.name : undefined}
              aria-current={!batchMode && isPlayingRow ? 'true' : undefined}
              onClick={e => {
                if (batchMode) {
                  if (e.detail <= 1) onSelectBatchTrack(i, e.shiftKey);
                  return;
                }
                return clickPlaysDirectly
                  ? play(s)
                  : setSelectedTrack({ provider: s.provider, id: s.id, accountId: s.accountId });
              }}
              onDoubleClick={() => {
                if (!batchMode && !clickPlaysDirectly) play(s);
              }}
              onKeyDown={e => {
                if (batchMode) {
                  if (e.code === 'Space') e.stopPropagation();
                  return;
                }
                if (!clickPlaysDirectly && e.key === 'Enter') {
                  e.preventDefault();
                  play(s);
                }
              }}
            >
              <span className="number">
                {batchMode ? (
                  <span className="nr-batch-checkbox" aria-hidden="true" />
                ) : isPlayingRow ? (
                  buffering ? (
                    '…'
                  ) : (
                    <span className={'nr-eq-bars' + (playing ? ' is-playing' : '')} aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                  )
                ) : (
                  String(i + 1).padStart(2, '0')
                )}
              </span>
              <span className="song-name">
                <SongArtwork song={s} size={80} className="song-placeholder" />
                <span className="lw-track-copy">
                  <span className="lw-track-title-row">
                    <b title={s.name}>{s.name}</b>
                    {showSourceTag && <SourceTag provider={s.provider} />}
                    {s.vip && (
                      <span className="nr-vip-chip" title="需要平台会员或绿钻完整播放">
                        VIP
                      </span>
                    )}
                  </span>
                  <small title={artistName}>{artistName}</small>
                </span>
              </span>
              <span className="nr-col-artist" title={artistName}>
                {artistName}
              </span>
              <span className="nr-col-album" title={albumName}>
                {albumName}
              </span>
              <span className="nr-col-dur">
                {s.duration || s.dt ? time((s.duration || s.dt) / 1000) : '—'}
              </span>
            </button>
            {hasRowActions && (
              <div className="nr-row-actions">
                {onInsert && !isPlayingRow && !s.unavailable && (
                  <button
                    type="button"
                    className="nr-row-act nr-interlude-btn"
                    aria-label={`临时插播 ${s.name}`}
                    title="临时插播一首，播完回到原进度"
                    onClick={() => onInsert(s)}
                  >
                    <Icon name="interlude" className="nr-icon is-xs" />
                  </button>
                )}
                {hasNeteaseRowBtn && canLike && (
                  <button
                    type="button"
                    className={'nr-row-act nr-heart-btn' + (isLiked ? ' is-liked' : '')}
                    aria-label={isLiked ? `取消喜欢 ${s.name}` : `喜欢 ${s.name}`}
                    aria-pressed={isLiked}
                    title={isLiked ? '取消喜欢' : '喜欢'}
                    disabled={likeBusy}
                    onClick={() => onToggleLike(s)}
                  >
                    <Icon name={isLiked ? 'heartFill' : 'heart'} className="nr-icon is-xs" />
                  </button>
                )}
                {((hasNeteaseRowBtn && canCollect) || canCollectCustom) && (
                  <button
                    type="button"
                    className="nr-row-act"
                    aria-label={`收藏 ${s.name} 到歌单`}
                    title="收藏到歌单"
                    onClick={() => onOpenPlaylistPicker(s)}
                  >
                    <Icon name="plus" className="nr-icon is-xs" />
                  </button>
                )}
                {hasNeteaseRowBtn && canRemoveFromPlaylist && (
                  <button
                    type="button"
                    className="nr-row-act is-danger"
                    aria-label={`从歌单移出 ${s.name}`}
                    title="从当前歌单移出"
                    disabled={isRemoving}
                    onClick={() => onRemoveFromPlaylist(s)}
                  >
                    <Icon name="trash" className="nr-icon is-xs" />
                  </button>
                )}
                {canRemoveCustom && (
                  <button
                    type="button"
                    className="nr-row-act is-danger"
                    aria-label={`从本机歌单移出 ${s.name}`}
                    title="从本机歌单移出"
                    onClick={() => onRemoveFromCustom?.(s)}
                  >
                    <Icon name="trash" className="nr-icon is-xs" />
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

const SKELETON_ROWS = [
  { titleW: '44%', artistW: '26%' },
  { titleW: '58%', artistW: '32%' },
  { titleW: '38%', artistW: '22%' },
  { titleW: '52%', artistW: '28%' },
  { titleW: '46%', artistW: '24%' },
  { titleW: '62%', artistW: '30%' },
  { titleW: '40%', artistW: '25%' },
];

export function TrackListSkeleton({ actionCount }) {
  return (
    <div className="table nr-skeleton-table" aria-hidden="true">
      <SongTableHeader />
      {SKELETON_ROWS.map((row, index) => (
        <div className={`nr-song-row-wrap${actionCount ? ' has-actions' : ''}`} key={index}>
          <div className="nr-skeleton-track">
            <span className="nr-sk-number"><i className="nr-sk-line" /></span>
            <span className="song-name">
              <span className="song-placeholder nr-sk-fill" />
              <span className="lw-track-copy">
                <i className="nr-sk-line" style={{ width: row.titleW }} />
                <small><i className="nr-sk-line is-sub" style={{ width: row.artistW }} /></small>
              </span>
            </span>
            <span className="nr-col-artist"><i className="nr-sk-line" style={{ width: row.artistW }} /></span>
            <span className="nr-col-album"><i className="nr-sk-line" style={{ width: row.titleW }} /></span>
            <span className="nr-col-dur"><i className="nr-sk-line nr-sk-dur" /></span>
          </div>
          {actionCount > 0 && (
            <span className="nr-row-actions">
              {Array.from({ length: actionCount }, (_, i) => <span className="nr-row-act" key={i}><i /></span>)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function BrowseCardsSkeleton({ kind }) {
  const recommended = kind === 'recommendation';
  const artist = kind === 'artist';
  return (
    <div className={`nr-skeleton-cards ${recommended ? 'recommend-lists' : `lw-card-grid ${artist ? 'nr-artist-grid' : 'nr-search-grid'}`}`} aria-hidden="true">
      {SKELETON_ROWS.slice(0, 6).map((row, index) => (
        <div key={index} className={recommended ? 'nr-rec-card' : `lw-card${artist ? ' nr-artist-card' : ''}`}>
          <span className={`lw-card-cover nr-sk-fill${artist ? ' nr-artist-cover' : ''}`} />
          <span className={recommended ? 'nr-rec-title' : 'lw-card-name'}>
            <i className="nr-sk-line" style={{ width: row.titleW }} />
          </span>
          {!recommended && <span className="lw-card-meta"><i className="nr-sk-line is-sub" style={{ width: row.artistW }} /></span>}
        </div>
      ))}
    </div>
  );
}

export const LocalEmptyState = memo(function LocalEmptyState({
  foldersCount,
  hasQuery,
  query,
  busy,
  message,
  messageRole,
  onPickFolder,
  onScan,
  onClearQuery,
}) {
  return (
    <div className="empty">
      <div className="empty-intro nr-local-empty">
        <span className="nr-empty-kicker">本地音乐工作区</span>
        <h2>
          {hasQuery
            ? `没有匹配“${query}”的本地歌曲`
            : foldersCount > 0
              ? '所选目录暂无可播音频'
              : '把本机音乐放进深夜电台'}
        </h2>
        <p>
          {hasQuery
            ? '试试更换歌名、歌手或专辑关键词，或切回「全部本地歌曲」。'
            : '支持 MP3、FLAC、WAV、M4A、OGG 与同名 .lrc 歌词，全程离线播放，不上传任何本机路径。'}
        </p>

        <div className="nr-local-formats" aria-label="支持格式">
          <span>MP3</span>
          <span>FLAC</span>
          <span>WAV</span>
          <span>M4A</span>
          <span>OGG</span>
          <span>.LRC</span>
        </div>

        <div className="nr-local-empty-actions">
          {hasQuery ? (
            <button type="button" className="nr-primary-btn" onClick={onClearQuery}>
              清空筛选
            </button>
          ) : (
            <button
              type="button"
              className="nr-primary-btn"
              disabled={busy}
              onClick={onPickFolder}
            >
              <Icon name="folderPlus" className="nr-icon is-sm" />
              添加本地音乐文件夹
            </button>
          )}
          {foldersCount > 0 && !hasQuery && (
            <button type="button" className="nr-soft-btn" disabled={busy} onClick={onScan}>
              <Icon name="refresh" className="nr-icon is-sm" />
              {busy ? '扫描中…' : '重新扫描'}
            </button>
          )}
        </div>

        {message && (
          <InlineNotice tone={messageRole === 'alert' ? 'err' : 'ok'} role={messageRole}>
            {message}
          </InlineNotice>
        )}
      </div>
    </div>
  );
});

export const EmptyState = memo(function EmptyState({
  platformFlavor,
  noSearchResults,
  ws,
  message,
  messageRole,
  activeProvider,
  search,
  searchInput,
  query,
  setQuery,
  profile,
  lists,
  openList,
  searchHistory,
  onPickHistory,
  onClearHistory,
  isSearchFocused = false,
  onFocusSearch,
  onCloseSearch,
  suggestItems = [],
  suggestLoading = false,
  suggestActiveIndex = -1,
  setSuggestActiveIndex,
  onSelectSuggestion,
  onSearchCompositionStart,
  onSearchCompositionEnd,
}) {
  const cards = Array.isArray(lists) ? lists : [];
  const metaOf = l => {
    const who = l.creator?.nickname || l.creator?.name || '';
    const n = Number.isFinite(Number(l.trackCount)) ? Number(l.trackCount) : null;
    return [who || '未知创建者', n == null ? '——' : `${n} 首`].join(' · ');
  };

  return (
    <div className="empty nr-online-empty">
      <div className="empty-intro">
        <span className="nr-empty-kicker">
          {activeProvider === 'netease' ? '网易云音乐工作区' : 'QQ 音乐工作区'}
        </span>
        <h2>
          {noSearchResults
            ? `没有找到“${ws.searchQuery}”`
            : ws.trackOrigin === 'recent'
              ? '暂无本地播放记录'
              : message === '歌单为空'
                ? '歌单为空'
                : '找到想听的音乐'}
        </h2>
        <p>
          {noSearchResults
            ? '换个关键词，或切换浏览平台再搜。'
            : ws.trackOrigin === 'recent'
              ? '播放网易云歌曲后，这里会显示本机记录。'
              : message === '歌单为空'
                ? '可以选择其他歌单或搜索歌曲。'
                : activeProvider === 'qqmusic'
                  ? '搜索歌曲或歌手，浏览社区匿名结果。'
                  : '搜索歌曲或歌手，选一首开始今晚的波段。'}
        </p>

        <SearchBox
          variant="empty"
          activeProvider={activeProvider}
          query={query}
          setQuery={setQuery}
          inputRef={searchInput}
          onSubmit={search}
          isFocused={isSearchFocused}
          onFocusSearch={onFocusSearch}
          onCloseSearch={onCloseSearch}
          suggestItems={suggestItems}
          suggestLoading={suggestLoading}
          activeIndex={suggestActiveIndex}
          setActiveIndex={setSuggestActiveIndex}
          onSelectSuggestion={onSelectSuggestion}
          onCompositionStart={onSearchCompositionStart}
          onCompositionEnd={onSearchCompositionEnd}
          onClearHistory={onClearHistory}
          hasHistory={Array.isArray(searchHistory) && searchHistory.length > 0}
        />

        {Array.isArray(searchHistory) && searchHistory.length > 0 && (
          <div className="nr-history-row" aria-label="最近搜索">
            <span className="nr-history-label">搜过</span>
            <div className="nr-history-chips">
              {searchHistory.map(term => (
                <button
                  key={term}
                  type="button"
                  className="nr-history-chip"
                  onClick={() => onPickHistory(term)}
                >
                  {term}
                </button>
              ))}
              <button
                type="button"
                className="nr-history-clear"
                onClick={onClearHistory}
                aria-label="清空搜索历史"
              >
                清空
              </button>
            </div>
          </div>
        )}

        {message !== '搜索歌曲，开始聆听' && (
          <InlineNotice tone={messageRole === 'alert' ? 'err' : 'ok'} role={messageRole}>
            {message}
          </InlineNotice>
        )}
      </div>

      <div className="empty-hint">
        <div className="nr-hint-head">
          <span>我的歌单</span>
          <p>
            {profile
              ? (cards.length ? '点封面打开歌单。' : '同步后的歌单会显示在这里。')
              : activeProvider === 'qqmusic'
                ? platformFlavor.qqmusic === 'mock'
                  ? '进入模拟账号后浏览模拟歌单。'
                  : '登录后可查看 QQ 歌单。'
                : '登录后可在上方同步你的网易云歌单。'}
          </p>
        </div>
        {cards.length > 0 && (
          <div className="lw-card-grid">
            {cards.map(l => (
              <button
                key={l.id}
                type="button"
                className="lw-card"
                title={l.name}
                aria-label={`打开歌单：${l.name}`}
                onClick={() => openList(l)}
              >
                <span className="lw-card-cover">
                  <PlaylistCover className="lw-card-img" url={l.coverImgUrl} />
                  <span className="lw-card-play" aria-hidden="true">
                    <Icon name="collection" />
                  </span>
                </span>
                <b className="lw-card-name">{l.name}</b>
                <small className="lw-card-meta">{metaOf(l)}</small>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

export const NowPanel = memo(function NowPanel({
  platformFlavor,
  song,
  playing,
  buffering,
  activeProvider,
  ws,
  mixedQueue = null,
  lwPreview,
  lyrics = null,
  lyricIndexStore = null,
  lyricStatus,
  showLyrics,
  setShowLyrics,
  setShowNowDetails,
  setView,
  setShowQueue,
  setConfirmClear,
  qqDiagnosticEnabled,
  qqDiagnostic,
  toggleQqDiagnostic,
}) {
  const storeIndex = useVisibleLyricIndex(lyricIndexStore);
  const lwLyrics = useMemo(() => lyricalLines(lyrics), [lyrics]);
  const previewLines = (() => {
    if (!Array.isArray(lyrics)) {
      return Array.isArray(lwPreview) ? lwPreview : [];
    }
    const line = lyrics[storeIndex];
    const lwCur = line ? lwLyrics.findIndex(l => l.at >= line.at) : -1;
    return lwCur >= 0 ? lwLyrics.slice(lwCur, lwCur + 2) : lwLyrics.slice(0, 2);
  })();
  return (
    <section id="now-details" className="now-panel" aria-label="正在播放">
      <button
        type="button"
        className="lw-close-details"
        onClick={() => setShowNowDetails(false)}
      >
        关闭播放详情
      </button>

      <div className="section-label">
        <span>正在播放</span>
        <span className="lw-status-pill" data-playing={playing ? 'true' : 'false'}>
          {buffering ? '缓冲中' : playing ? '播放中' : song ? '已暂停' : '待播放'}
        </span>
      </div>

      <div className={'cover-frame' + (!song ? ' is-empty' : '')}>
        <button
          type="button"
          className="lw-cover-link"
          aria-label="打开正在播放"
          onClick={() => {
            setView('stage');
            setShowLyrics(false);
          }}
        >
          <SongArtwork song={song} size={500} className="now-cover" variant="panel" />
        </button>
      </div>

      <div className="now-meta">
        <h2>
          <button
            type="button"
            className="lw-now-title"
            onClick={() => {
              setView('stage');
              setShowLyrics(false);
            }}
          >
            {song?.name || '从一首歌开始'}
          </button>
        </h2>
        {song && (
          <p>
            <SourceTag provider={song.provider} browsing={activeProvider} /> · {artist(song)}
          </p>
        )}
      </div>

      <div className="lyric-title">
        <button
          type="button"
          onClick={() => {
            setShowQueue(true);
            setConfirmClear(false);
          }}
        >
          {mixedQueue?.tracks?.length
            ? `跨源队列 · ${mixedQueue.tracks.length} 首`
            : `播放队列 · ${ws.queue?.tracks?.length || 0} 首`}
        </button>
      </div>

      {activeProvider === 'qqmusic' && platformFlavor.qqmusic === 'community' && (
        <>
          <div className="lyric-title">
            <button type="button" onClick={toggleQqDiagnostic} aria-pressed={qqDiagnosticEnabled}>
              QQ 播放诊断{qqDiagnosticEnabled ? '：开' : '：关'}
            </button>
          </div>
          {qqDiagnosticEnabled && (
            <div className="lyric-preview nr-diag-box" role="status" aria-label="QQ 播放诊断结果">
              {qqDiagnostic ? (
                <>
                  <p>
                    阶段：{qqDiagnostic.stage} · 会话字段：
                    {qqDiagnostic.session_fields ? '存在' : '未确认'} · 登录态：
                    {qqDiagnostic.uses_login ? '已附加请求' : '尚未附加请求'}
                  </p>
                  <p>
                    会话：{qqDiagnostic.session_validity} · 过期：{qqDiagnostic.session_expiry} ·
                    上游身份：{qqDiagnostic.upstream_identity_match}
                  </p>
                  <p>
                    参数结构：{qqDiagnostic.request_complete ? '完整' : '未确认'} ·
                    响应码（顶层/模块/曲目）：{qqDiagnostic.top_code ?? '未知'}/
                    {qqDiagnostic.module_code ?? '未知'}/{qqDiagnostic.business_code ?? '未知'} ·
                    地址结构和来源：{qqDiagnostic.valid_url ? '校验通过' : '未通过或未获得'}
                  </p>
                  <p>
                    账号代次：
                    {qqDiagnostic.generation_match == null
                      ? '未知'
                      : qqDiagnostic.generation_match
                        ? '匹配'
                        : '冲突'}{' '}
                    · 文件标识：{qqDiagnostic.media_mid_present ? '存在' : '缺失'} ·
                    与歌曲标识相同：
                    {qqDiagnostic.media_mid_matches_song_mid == null
                      ? '未知'
                      : qqDiagnostic.media_mid_matches_song_mid
                        ? '是'
                        : '否'}
                    {qqDiagnostic.failure ? ' · ' + qqDiagnostic.failure : ''}
                  </p>
                </>
              ) : (
                <p>尚无诊断结果</p>
              )}
            </div>
          )}
        </>
      )}

      <div className="lyric-title">
        <span>歌词片段</span>
        <button type="button" onClick={() => setShowLyrics(!showLyrics)}>
          {showLyrics ? '收起' : '查看歌词'}
        </button>
      </div>

      <div className="lyric-preview">
        {previewLines.length ? (
          previewLines.map((l, i) => (
            <p key={i} className={i === 0 ? 'highlight' : ''}>
              {l.text}
            </p>
          ))
        ) : (
          <p>
            {lyricStatus === 'loading'
              ? '正在加载歌词…'
              : lyricStatus === 'error'
                ? '歌词加载失败'
                : lyricStatus === 'idle'
                  ? '点击播放后显示歌词'
                  : lyricStatus === 'instrumental'
                    ? '纯音乐，暂无歌词'
                    : '这首歌暂未提供歌词'}
          </p>
        )}
      </div>
    </section>
  );
});
