import React from 'react';
import { InlineNotice } from './Artwork.jsx';

export function PlaylistStorageNotice({ notice }) {
  if (!notice) return null;
  const { message, error, onRetry } = notice;
  return (
    <InlineNotice tone={error ? 'err' : 'ok'}>
      {message}
      {onRetry && (
        <>
          {' '}
          <button type="button" className="nr-soft-btn" onClick={onRetry}>
            重试歌单同步
          </button>
        </>
      )}
    </InlineNotice>
  );
}
