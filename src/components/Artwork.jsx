import { useDelayedProgress } from '../hooks/useUiTiming.js';
import React, { memo, useEffect, useState } from 'react';
import { playlistCoverUrl, coverUrl } from '../cover.js';
import {
  getCachedLocalCover,
  getLocalCoverFetcher,
  loadLocalCover,
  subscribeLocalCoverFetcher,
} from '../local-cover-cache.js';
import { providerLabel } from '../utils/format.js';

function useImageFailure(src) {
  const [state, setState] = useState({ src, failed: false });
  if (state.src !== src) setState({ src, failed: false });
  return [state.src === src && state.failed, () => setState({ src, failed: true })];
}

export const PlaylistCover = memo(function PlaylistCover({ url, className }) {
  const src = playlistCoverUrl(url);
  const [failed, markFailed] = useImageFailure(src);
  if (src && !failed) {
    return (
      <img
        className={className}
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={markFailed}
      />
    );
  }
  return <span className={`${className} lw-cover-fallback`} aria-hidden="true" />;
});

export function useSongCover(song, size) {
  const directSrc = coverUrl(song, size);
  const localId = !directSrc && song?.provider === 'local' && song?.id ? String(song.id) : null;
  const [resolvedLocal, setResolvedLocal] = useState(() => {
    const src = localId && getCachedLocalCover(localId);
    return src ? { id: localId, src } : null;
  });

  useEffect(() => {
    if (!localId) return;
    let request = 0;
    const refresh = () => {
      const token = ++request;
      const fetcher = getLocalCoverFetcher();
      if (!fetcher) {
        setResolvedLocal(null);
        return;
      }
      const cached = getCachedLocalCover(localId);
      if (cached !== undefined) {
        setResolvedLocal(prev => prev?.id === localId && prev.src === cached
          ? prev : cached ? { id: localId, src: cached } : null);
        return;
      }
      setResolvedLocal(null);
      void loadLocalCover(localId, fetcher).then(src => {
        if (token === request && src) setResolvedLocal({ id: localId, src });
      });
    };
    const unsubscribe = subscribeLocalCoverFetcher(refresh);
    refresh();
    return () => {
      request++;
      unsubscribe();
    };
  }, [localId]);

  const src = directSrc || (localId && resolvedLocal?.id === localId ? resolvedLocal.src : null);
  return src;
}

export const SongArtwork = memo(function SongArtwork({ song, size, className, variant = 'small' }) {
  const src = useSongCover(song, size);
  const [failed, markFailed] = useImageFailure(src);
  if (src && !failed) {
    return (
      <img
        className={className}
        src={src}
        alt={variant === 'stage' ? `${song?.name || '歌曲'} 专辑封面` : ''}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={markFailed}
      />
    );
  }
  if (variant === 'stage') {
    return (
      <div
        className="lw-stage-placeholder"
        role="img"
        aria-label={song ? `${song.name}，暂无封面` : '暂无封面'}
      >
        <span className="nr-vinyl-glow" aria-hidden="true" />
      </div>
    );
  }
  if (variant === 'panel') {
    return <div className="now-cover lw-cover-fallback" aria-hidden="true" />;
  }
  return <span className={`${className} lw-cover-fallback`} aria-hidden="true" />;
});

export const SourceTag = memo(function SourceTag({ provider, browsing }) {
  if (!provider) return null;
  const label = providerLabel(provider);
  return (
    <span className={'lw-source-tag' + (provider !== browsing ? ' is-other' : '')}>
      {provider !== browsing ? '来源：' : ''}
      {label}
    </span>
  );
});

export function InlineNotice({ tone = 'err', role, children }) {
  if (!children) return null;
  return (
    <p className="lw-notice" data-tone={tone} role={role || (tone === 'err' ? 'alert' : 'status')}>
      {children}
    </p>
  );
}

// 温润鹅卵石主播放键：保持 .play-toggle 与无障碍状态语义，彻底告别锋利方框。
export const PlayButton = memo(function PlayButton({ playing, buffering, pending, onClick, disabled, size = 'md' }) {
  const showBuffer = useDelayedProgress(buffering || pending);
  const state = playing || buffering ? 'pause' : 'play';
  return (
    <button
      type="button"
      className={`play-toggle nr-play-pebble is-${size}`}
      onClick={onClick}
      disabled={disabled}
      aria-disabled={disabled}
      aria-label={state === 'pause' ? '暂停' : '播放'}
      data-state={state}
      data-buffering={showBuffer ? 'true' : 'false'}
    >
      <svg className="nr-play-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path className="nr-play-triangle" d="M6 5.6c0-1.4 1.4-2.2 2.6-1.5l10.5 6.4q1.8 1.5 0 3L8.6 19.9C7.4 20.6 6 19.8 6 18.4Z" />
        <g className="nr-pause-bars">
          <rect x="5.5" y="4.5" width="4.6" height="15" rx="1.8" />
          <rect x="13.9" y="4.5" width="4.6" height="15" rx="1.8" />
        </g>
      </svg>
    </button>
  );
});
