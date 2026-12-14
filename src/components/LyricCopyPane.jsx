import React, { useId, useMemo, useRef, useState } from 'react';
import { plainLyricText } from '../lyrics.js';
import './LyricCopyPane.css';

export function LyricCopyPane({ snapshot }) {
  const preview = useRef(null);
  const copy = useRef(null);
  const helpId = useId();
  const [withTranslation, setWithTranslation] = useState(false);
  const [result, setResult] = useState('');
  const [pending, setPending] = useState(false);
  const text = useMemo(() => plainLyricText(snapshot.lyrics, { withTranslation }), [snapshot, withTranslation]);

  const copyLyrics = async () => {
    if (pending || !text) return;
    setPending(true);
    setResult('');
    const field = preview.current;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch { /* Clipboard access may be unavailable in the system WebView. */ }
    if (!field.isConnected) return;
    if (!copied) {
      // A real selection doubles as the manual fallback; no extra WebView permissions.
      field.focus({ preventScroll: true });
      field.select();
      try { copied = document.execCommand?.('copy') === true; } catch { /* Use Ctrl/⌘+C. */ }
      if (copied) {
        field.setSelectionRange(0, 0);
        copy.current.focus({ preventScroll: true });
      }
    }
    setResult(copied ? '已复制整首歌词' : '已选中歌词，请按 Ctrl+C 或 ⌘C 复制');
    setPending(false);
  };

  return (
    <>
      {snapshot.songName && <p className="nr-lyric-copy-song">{snapshot.songName}</p>}
      {snapshot.hasTranslation && (
        <div className="nr-lyric-toggles" role="group" aria-label="复制格式">
          {[false, true].map(includes => (
            <button
              key={String(includes)}
              type="button"
              className={'nr-pill-toggle' + (withTranslation === includes ? ' is-on' : '')}
              aria-pressed={withTranslation === includes}
              aria-disabled={pending || undefined}
              onClick={() => {
                if (pending || includes === withTranslation) return;
                setResult('');
                setWithTranslation(includes);
              }}
            >
              {includes ? '原词＋译文' : '仅原词'}
            </button>
          ))}
        </div>
      )}
      <textarea
        className="nr-lyric-copy-text"
        ref={preview}
        aria-label="可复制的歌词正文"
        aria-describedby={helpId}
        readOnly
        spellCheck={false}
        value={text}
      />
      <footer className="nr-lyric-copy-footer">
        <p id={helpId} role="status">
          {result || '可选中几句复制，不含时间戳。'}
        </p>
        <button
          ref={copy}
          type="button"
          className="nr-primary-btn"
          aria-disabled={pending || undefined}
          onClick={copyLyrics}
        >
          复制全部
        </button>
      </footer>
    </>
  );
}
