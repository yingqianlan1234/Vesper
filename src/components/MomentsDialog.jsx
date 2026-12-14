import React, { useState } from 'react';
import { artist, time } from '../utils/format.js';
import { belongsToWorkspace, momentFor, momentKey, readMoments, writeMoments } from '../moments.js';
import { Icon } from './Icons.jsx';
import { LyricCopyPane } from './LyricCopyPane.jsx';
import './MomentsDialog.css';

const source = { netease: '网易云', qqmusic: 'QQ 音乐', local: '本地' };
const stamp = pin => time(pin.atMs / 1000);

export function MomentsDialog({ draft, lyricSnapshot, workspaces, onClose, onReplay }) {
  const [copyMode, setCopyMode] = useState(false);
  const [rows, setRows] = useState(readMoments);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const visible = rows?.filter(pin => belongsToWorkspace(pin, workspaces)) ?? [];
  const canSave = rows && draft && belongsToWorkspace(draft, workspaces);
  const copying = Boolean(lyricSnapshot && (copyMode || !canSave));
  const existing = canSave && visible.find(pin => momentKey(pin) === momentKey(draft));

  const change = (pin, remove) => {
    if (!pin) return setMessage('请用简短的文字做备注，不要填写链接或登录信息');
    try {
      setRows(writeMoments(pin, remove));
      setMessage(remove ? '已删除这个片刻' : '已保存 · ' + stamp(pin));
      setDeleting(null);
    } catch (e) {
      setMessage(e.message);
    }
  };
  const replay = async pin => {
    if (pending) return;
    setPending(true);
    setMessage('正在打开原曲…');
    try {
      if (await onReplay(pin)) return onClose();
    } catch { /* old or inaccessible recording */ }
    setPending(false);
    setMessage('暂时无法回听原曲，请检查账号或歌曲是否可用');
  };

  return (
    <div className="overlay" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="dialog nr-moments" role="dialog" aria-modal="true" aria-labelledby="moments-title">
        <header>
          {lyricSnapshot && canSave ? (
            <div className="nr-lyric-toggles" role="group" aria-label="歌词操作">
              {[false, true].map(copy => (
                <button key={String(copy)} type="button" id={copying === copy ? 'moments-title' : undefined}
                  className={'nr-pill-toggle' + (copying === copy ? ' is-on' : '')}
                  aria-pressed={copying === copy} disabled={pending} onClick={() => setCopyMode(copy)}>
                  {copy ? '复制歌词' : '记下片刻'}
                </button>
              ))}
            </div>
          ) : <h2 id="moments-title">{copying ? '复制歌词' : '我的片刻'}</h2>}
          <button type="button" className="nr-close-btn" onClick={onClose}
            aria-label={lyricSnapshot ? '关闭歌词操作' : '关闭我的片刻'}>
            <Icon name="close" />
          </button>
        </header>
        {copying && <LyricCopyPane snapshot={lyricSnapshot} />}
        {/* Keep an unfinished note and the list position while switching modes. */}
        <div className="nr-moments-body" hidden={copying}>
          {canSave && (
            <form onSubmit={e => {
              e.preventDefault();
              const note = e.currentTarget.elements.note.value;
              change(momentFor({ ...draft.track, accountId: draft.owner }, draft.atMs / 1000, note), false);
            }}>
              <div>
                <Icon name="moment" className="nr-icon is-sm" />
                <b>{stamp(draft)}</b>
                <strong>{draft.track.name}</strong>
              </div>
              <div>
                <input name="note" maxLength={80} aria-label="片刻备注" placeholder="写点什么（可选）"
                  defaultValue={existing?.note ?? ''} autoComplete="off" />
                <button type="submit" className="nr-primary-btn" disabled={pending}>
                  {existing ? '更新备注' : '保存片刻'}
                </button>
              </div>
            </form>
          )}
          <p role="status">{!rows ? '读取片刻失败，未覆盖本机数据' : message ||
            (lyricSnapshot || visible.length ? '只保存在本机 · 回听从标记前 2 秒开始' : '播放时在这里落针，或右键歌词收藏这一句。')}</p>
          {!!visible.length && (
            <ul aria-label="本机片刻">
              {visible.map(pin => {
                const key = momentKey(pin);
                const label = pin.track.name + ' ' + stamp(pin);
                const confirming = deleting === key;
                return (
                  <li key={key}>
                    <button type="button" className="nr-moment-play" disabled={pending}
                      onClick={() => replay(pin)} aria-label={'回听 ' + label + ' ' + pin.note}>
                      <b><Icon name="play" className="nr-icon is-xs" />{stamp(pin)}</b>
                      <span>
                        <strong title={pin.note || pin.track.name}>{pin.note || pin.track.name}</strong>
                        <small>{[source[pin.track.provider], pin.note && pin.track.name, artist(pin.track)].filter(Boolean).join(' · ')}</small>
                      </span>
                    </button>
                    {confirming && (
                      <button className="nr-soft-btn" onClick={() => setDeleting(null)}>取消</button>
                    )}
                    <button type="button" className={confirming ? 'nr-danger-btn' : 'nr-close-btn'}
                      disabled={pending} aria-label={(confirming ? '确认删除 ' : '删除片刻 ') + label}
                      onClick={() => confirming ? change(pin, true) : setDeleting(key)}>
                      {confirming ? '删除' : <Icon name="trash" className="nr-icon is-sm" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {rows?.length > visible.length && <p>在线歌曲的片刻需验证原账号后查看。</p>}
        </div>
      </section>
    </div>
  );
}
