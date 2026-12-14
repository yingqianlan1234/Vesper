import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { plainLyricText } from '../lyrics.js';
import { Icon } from './Icons.jsx';
import './LyricCopyDialog.css';

export function LyricCopyDialog({ snapshot, onClose }) {
  const dialog = useRef(null);
  const preview = useRef(null);
  const copy = useRef(null);
  const titleId = useId();
  const helpId = useId();
  const [withTranslation, setWithTranslation] = useState(false);
  const [result, setResult] = useState('');
  const [pending, setPending] = useState(false);
  const text = useMemo(() => plainLyricText(snapshot.lyrics, { withTranslation }), [snapshot, withTranslation]);

  useLayoutEffect(() => {
    const box = dialog.current;
    box.showModal();
    copy.current.focus({ preventScroll: true });
    return () => {
      box.close();
      if (snapshot.opener.isConnected) snapshot.opener.focus({ preventScroll: true });
    };
  }, [snapshot]);

  const copyLyrics = async () => {
    if (pending || !text) return;
    setPending(true);
    setResult('');
    const field = preview.current;
    const box = dialog.current;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch { /* Clipboard access may be unavailable in the system WebView. */ }
    if (!box.open) return;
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
    <dialog
      className="dialog nr-lyric-copy-dialog"
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={helpId}
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
    >
      <header className="nr-lyric-copy-header">
        <div>
          <h2 id={titleId}>复制歌词</h2>
          {snapshot.songName && <p className="nr-lyric-copy-song">{snapshot.songName}</p>}
        </div>
        <button type="button" className="nr-close-btn" onClick={onClose} aria-label="关闭复制歌词">
          <Icon name="close" />
        </button>
      </header>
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
    </dialog>
  );
}
