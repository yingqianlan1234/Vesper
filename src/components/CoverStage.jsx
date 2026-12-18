import React, { memo, useEffect, useState } from 'react';
import { useVisibleLyricIndex } from '../hooks/useVisibleLyricIndex.js';
import { artist, album } from '../utils/format.js';
import { useSongCover } from './Artwork.jsx';
import { Orbit } from './Orbit.jsx';
import { extractStagePalette, fallbackHues } from '../accent.js';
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
  if (mode === "glow" || mode === "orbit" || mode === "poem") {
    return <LyricStage {...{ mode, song, running, lyrics, index, status, actions, trial }} />;
  }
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

function LyricStage({ mode, song, running, lyrics, index, status, actions, trial }) {
  const poem = mode === 'poem';
  const orbit = mode === 'orbit';
  const src = useSongCover(song, 200);
  const [palette, setPalette] = useState(fallbackHues);
  useEffect(() => {
    if (poem) return;
    const controller = new AbortController();
    extractStagePalette(src, controller.signal).then(colors => {
      if (!controller.signal.aborted) setPalette(colors);
    });
    return () => controller.abort();
  }, [src, poem]);

  const byline = [artist(song), album(song).name].filter(Boolean).join(' · ');
  const identity = song.id != null && song.id !== ''
    ? JSON.stringify([song.provider, song.id])
    : JSON.stringify([song.name, artist(song), album(song).name]);
  const titleOnly = status === 'instrumental' || (!lyrics.length && status !== 'loading' && status !== 'error');
  const single = titleOnly || !lyrics.length;
  const offsets = single ? [0] : poem ? [-2, -1, 0, 1, 2] : [-1, 0, 1];
  return (
    <div className={'cover-stage cs-verse cs-' + mode} data-paused={poem && !running ? true : undefined} style={{
      '--motion': running ? 'running' : 'paused',
      ...(!poem && { '--hue-a': palette[0], '--hue-b': palette[1] }),
    }}>
      {orbit && <Orbit identity={identity} palette={palette} />}
      {mode === 'glow' && <div className="cs-wash" />}
      <div className="cs-header">
        {trial && <span className="nr-trial-chip">试听</span>}
        {actions}
      </div>
      <div className="cs-window">
        {offsets.map(offset => {
          const row = index + offset;
          const line = single ? (titleOnly ? song.name : empty[status]) : lyrics[row]?.text;
          return line ? (
            <p key={row} title={line} aria-current={!offset}
              style={{ '--row': offset, '--chars': Array.from(line).length }}>{line}</p>
          ) : null;
        })}
      </div>
      {!orbit && <div className="cs-signature">
        {src && <img key={src} src={src} alt="" referrerPolicy="no-referrer"
          onError={event => { event.currentTarget.hidden = true; }} />}
        <div>
          {!poem && <strong title={song.name}>{song.name}</strong>}
          <span title={poem ? byline : artist(song)}>{poem ? byline : artist(song)}</span>
        </div>
      </div>}
    </div>
  );
}
