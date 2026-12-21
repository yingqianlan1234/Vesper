import React, { useState } from 'react';
import { useHomeSection } from '../hooks/useLibraryBrowse.js';
import { artist, time } from '../utils/format.js';
import { InlineNotice, PlaylistCover, SongArtwork } from './Artwork.jsx';
import { Icon } from './Icons.jsx';

function Status({ section, empty }) {
  if (section.loading) return <span role="status">正在加载…</span>;
  if (section.error) return <span role="alert">{section.error} <button type="button"
    className="nr-soft-btn" onClick={section.retry}>重试</button></span>;
  return section.data.length ? null : <span>{empty}</span>;
}

export function DiscoverHome({
  createLoader, discover, ws, provider, mock, message, messageRole,
  resumeSong: restoredSong, resumePosition, onResume, openList, play,
}) {
  const [load] = useState(createLoader);
  const [group, setGroup] = useState(discover?.resources ? 'resources' : 'playlists');
  const [publicRequested, setPublicRequested] = useState(group === 'playlists');
  const resume = useHomeSection('resumeSong', !!ws.profile && !ws.identityUnknown, load);
  const resumeSong = restoredSong && resume.data[0]?.id === restoredSong.id ? restoredSong : null;
  const daily = useHomeSection('daily', discover?.daily, load);
  const resources = useHomeSection('resources', discover?.resources, load);
  const playlists = useHomeSection('playlists', discover?.playlists && publicRequested, load);
  const newsong = useHomeSection('newsong', discover?.newsong, load);
  const lists = group === 'resources' ? resources : playlists;
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
  const date = now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
  const start = (tracks, index = 0) => {
    const track = tracks[index];
    if (track) play(track, { tracks, index, source: 'recommendation', provider,
      accountId: track.accountId }, { autoOpenStage: true });
  };
  const playAll = section => <button type="button" className="nr-primary-btn"
    disabled={!section.data.length} onClick={() => start(section.data)}>
    <Icon name="play" className="nr-icon is-sm" />播放全部
  </button>;

  return <div className="discover-home">
    <h1>{greeting}，今天想听点什么？</h1>
    {message && message !== '搜索歌曲，开始聆听' &&
      <InlineNotice role={messageRole} tone={messageRole === 'alert' ? 'err' : 'ok'}>{message}</InlineNotice>}
    {!ws.profile && !ws.accountBusy && <p>{provider === 'netease' ? '登录后同步网易云歌单。'
      : mock ? '进入模拟账号后浏览模拟歌单。' : '登录后可查看 QQ 歌单。'}</p>}
    {resume.error && <span role="alert">{resume.error}</span>}
    {(discover?.daily || resumeSong) && <div className="home-features">
      {discover?.daily && <section className="home-daily">
        <span>{date}</span><h2>每日推荐</h2>
        <Status section={daily} empty="暂无推荐歌曲" />
        {daily.data.length > 0 && <span className="home-first">
          <SongArtwork song={daily.data[0]} size={80} className="home-thumb" />
          {daily.data[0].name} · 共 {daily.data.length} 首
        </span>}
        {playAll(daily)}
      </section>}
      {resumeSong && <button type="button" className="nr-resume" onClick={onResume}>
        <SongArtwork song={resumeSong} size={200} className="home-record" />
        <span><b>{resumeSong.name}</b><small>{artist(resumeSong)} · {time(resumePosition)}</small>
          <progress aria-label="续播进度" value={resumePosition} max={resumeSong.duration / 1000 || 1} />
          继续播放</span>
      </button>}
    </div>}
    {(discover?.resources || discover?.playlists) && <section>
      <div className="home-line"><h2>推荐歌单</h2>
        {['resources', 'playlists'].filter(kind => discover[kind]).map(kind =>
          <button key={kind} type="button" aria-pressed={group === kind} className="nr-soft-btn"
            onClick={() => {
              if (kind === 'playlists') setPublicRequested(true);
              setGroup(kind);
            }}>{kind === 'resources' ? '为你推荐' : '全部推荐'}</button>)}
      </div>
      <Status section={lists} empty="暂无推荐歌单" />
      <div className="home-covers">{lists.data.slice(0, 5).map(list =>
        <button key={list.id} type="button" onClick={() => openList(list)} title={list.name}>
          <PlaylistCover url={list.picUrl || list.coverImgUrl} className="home-art" />
          <span>{list.name}</span>
        </button>)}</div>
    </section>}
    {discover?.newsong && <section className="home-new">
      <div className="home-line"><h2>推荐新歌</h2>{playAll(newsong)}</div>
      <Status section={newsong} empty="暂无推荐歌曲" />
      <div className="home-songs">{newsong.data.slice(0, 6).map((track, index) =>
        <button key={track.id} type="button" onClick={() => start(newsong.data, index)}>
          <SongArtwork song={track} size={100} className="home-thumb" />
          <span><b>{track.name}</b><small>{artist(track)}</small></span>
          {track.vip && <span className="nr-vip-chip">VIP</span>}
          {time(track.duration / 1000)}
        </button>)}</div>
    </section>}
  </div>;
}
