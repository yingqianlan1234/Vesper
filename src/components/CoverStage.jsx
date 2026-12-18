import React, { memo } from 'react';
import { useVisibleLyricIndex } from '../hooks/useVisibleLyricIndex.js';
import { artist } from '../utils/format.js';
import { useSongCover } from './Artwork.jsx';
import './CoverStage.css';

const bars = Array.from({ length: 61 }, (_, i) => {
  const height = .07 + Math.sin(Math.PI * i / 60) * (.57 + .21 * Math.cos(i * .63) + .13 * Math.cos(i * 1.47));
  return <i key={i} style={{
    height: height * 100 + '%', backgroundPosition: i / 60 * 100 + '% center',
    animationDelay: -i * .23 + 's',
  }} />;
});

const Cover = memo(function Cover({ mode, song }) {
  const src = useSongCover(song, 800);
  return (
    <div className="cs-art" role="img" aria-label={song.name + ' 专辑封面'}
      style={{ '--cover': src ? 'url(' + JSON.stringify(src) + ')' : 'var(--nr-bg-canvas)' }}>
      {mode === 'score' ? bars : mode === 'folds' ? <><i /><i /><i /></> : <i />}
    </div>
  );
});

const empty = { loading: '歌词加载中…', error: '歌词加载失败', instrumental: '纯音乐' };
const verticalScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function needsHorizontal(line) {
  if (!line) return false;
  const runs = line.split(verticalScript);
  return runs.length === 1 || runs.some(run => run.length >= 12);
}

export function CoverStage({ mode, song, running, lyrics, indexStore, status, actions, trial }) {
  const index = useVisibleLyricIndex(indexStore);
  const previous = lyrics[index - 1]?.text;
  const current = lyrics[index]?.text || (lyrics.length ? '' : empty[status] || '暂无歌词');
  const next = lyrics[index + 1]?.text;
  const folds = mode === 'folds';
  const horizontal = folds && [previous, current, next].some(needsHorizontal);
  const length = Array.from(current).length;
  const info = (
    <div className="cs-song">
      <strong title={song.name}>{song.name}</strong>
      <span>{artist(song)}</span>
      {trial && <span className="nr-trial-chip">试听</span>}
    </div>
  );
  return (
    <div className={'cover-stage cs-' + mode} style={{ '--motion': running ? 'running' : 'paused' }}>
      <div className="cs-header">{!folds && info}{actions}</div>
      <Cover mode={mode} song={song} />
      <div className={'cs-lines' + (horizontal ? ' is-horizontal' : '')}>
        {folds && <p>{previous}</p>}
        <h1 key={index} title={current} style={{ '--chars': Math.max(1, length) }}>{current}</h1>
        {mode !== 'curtain' && <p>{next}</p>}
        {folds && info}
      </div>
    </div>
  );
}
