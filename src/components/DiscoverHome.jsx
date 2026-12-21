import React, { useEffect, useRef, useState } from 'react';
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
  const resume = useHomeSection('resumeSong', !!ws.profile && !ws.identityUnknown, load);
  const resumeSong = restoredSong && resume.data[0]?.id === restoredSong.id ? restoredSong : null;
  // 续播条退场：resumeSong 变 null 只发生在真正起播/切歌等状态清除时，此时保留最后一帧
  // 快照走完 CSS 收拢动画再卸载，避免整卡瞬间消失、首页布局跳变。未起播时 resumeSong
  // 一直在，快照机制不触发，条不会自行消失。切源/切账号靠 App 传入的 key 重挂载清掉快照；
  // 系统减少动态效果时跳过快照、立即卸载（与基线行为一致）。
  const lastResumeRef = useRef(null);
  const [leavingResume, setLeavingResume] = useState(null);
  useEffect(() => {
    if (resumeSong) {
      lastResumeRef.current = { song: resumeSong, position: resumePosition };
      setLeavingResume(cur => (cur ? null : cur));
      return undefined;
    }
    const last = lastResumeRef.current;
    lastResumeRef.current = null;
    if (!last || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    setLeavingResume(last);
    const timer = setTimeout(() => setLeavingResume(null), 460);
    return () => clearTimeout(timer);
  }, [resumeSong, resumePosition]);
  const shownResume = resumeSong
    ? { song: resumeSong, position: resumePosition, leaving: false }
    : leavingResume ? { ...leavingResume, leaving: true } : null;
  const daily = useHomeSection('daily', discover?.daily, load);
  // 「为你推荐」与「全部推荐」同属网易云个性化歌单池、实测内容重合，只保留一组：
  // 有 resources（为你推荐）时用它，否则退到 playlists。
  const lists = useHomeSection(discover?.resources ? 'resources' : 'playlists',
    discover?.resources || discover?.playlists, load);
  const newsong = useHomeSection('newsong', discover?.newsong, load);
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
    {(discover?.daily || shownResume) && <div className={`home-features${shownResume?.leaving ? ' is-resume-leaving' : ''}`}>
      {discover?.daily && <section className="home-daily">
        <span>{date}</span><h2>每日推荐</h2>
        <Status section={daily} empty="暂无推荐歌曲" />
        {daily.data.length > 0 && <span className="home-first">
          <SongArtwork song={daily.data[0]} size={80} className="home-thumb" />
          {daily.data[0].name} · 共 {daily.data.length} 首
        </span>}
        {playAll(daily)}
      </section>}
      {shownResume && <div className={`home-resume-wrap${shownResume.leaving ? ' is-leaving' : ''}`}>
        <button type="button" className="nr-resume" onClick={shownResume.leaving ? undefined : onResume}
          disabled={shownResume.leaving} aria-hidden={shownResume.leaving || undefined}
          tabIndex={shownResume.leaving ? -1 : undefined}>
          <SongArtwork song={shownResume.song} size={200} className="home-record" />
          <span><b>{shownResume.song.name}</b>
            <small>{artist(shownResume.song)} · {time(shownResume.position)}
              {shownResume.song.duration > 0 && <> / {time(shownResume.song.duration / 1000)}</>}</small>
            <progress aria-label="续播进度" value={shownResume.position} max={shownResume.song.duration / 1000 || 1} />
            <span className="home-resume-cta"><Icon name="play" className="nr-icon is-sm" />继续播放</span></span>
        </button>
      </div>}
    </div>}
    {(discover?.resources || discover?.playlists) && <section>
      <div className="home-line"><h2>推荐歌单</h2></div>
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
