import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { WEEKS, dayKey, monday, shiftDay } from '../listening-days.js';

const PAGE = WEEKS / 2;
const weekDays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const monthDay = date => `${date.getMonth() + 1}月${date.getDate()}日`;
const colorLevel = ms => !ms ? 0 : ms < 900000 ? 1 : ms < 3600000 ? 2 : ms < 7200000 ? 3 : 4;

function duration(ms, short = false) {
  if (!ms) return '0 秒';
  if (ms < 1000) return short ? '<1秒' : '不足 1 秒';
  const hours = Math.floor(ms / 3600000);
  const mins = Math.floor(ms / 60000) % 60;
  const secs = Math.floor(ms / 1000) % 60;
  if (!short) return [
    hours && `${hours} 小时`, (hours || mins) && `${mins} 分`, `${secs} 秒`,
  ].filter(Boolean).join(' ');
  return [
    hours && `${hours}时`,
    mins && `${mins}分`,
    !hours && !mins && `${secs}秒`,
  ].filter(Boolean).join('');
}

function useToday() {
  const [today, setToday] = useState(() => dayKey(new Date()));
  useEffect(() => {
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      const now = new Date();
      setToday(dayKey(now));
      timer = setTimeout(refresh, shiftDay(now, 1) - now + 10);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return today;
}

function ListeningCalendar({ dates, days, today, selected, select }) {
  const [cursor, setCursor] = useState(null);
  const [hover, setHover] = useState(null);
  const last = dates.findLastIndex(d => d.key <= today);
  const focus = cursor !== null && cursor <= last ? cursor : Math.min(last, selected * 7 + 6);
  const inspected = dates[hover ?? focus];
  const describe = d => `${d.date.getFullYear()}年${monthDay(d.date)} ${d.label} · ${duration(days[d.key])}`;
  function move(event, index) {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const offsets = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    const next = dates[index + offset];
    if (next && next.key <= today) {
      event.currentTarget.closest('[role="grid"]').querySelector(`[data-date="${next.key}"]`)?.focus();
    }
  }
  return (
    <>
      <div className="nr-weekly-map" onMouseLeave={() => setHover(null)}>
        <div className="nr-weekly-row" aria-hidden="true">
          {dates.map(({ date }, index) => {
            if (index % 7 || (index && date.getDate() > 7)) return null;
            if (!index && dates[7].date.getMonth() !== date.getMonth()) return null;
            return <span key={index} style={{ gridColumn: 1 + index / 7, justifySelf: index / 7 === PAGE - 1 ? 'end' : 'start' }}>{date.getMonth() + 1}月</span>;
          })}
        </div>
        <div role="grid" aria-label="每日听歌时长，方向键移动，回车查看当周">
          {weekDays.map((day, row) => (
            <div className="nr-weekly-row" role="row" key={day}>
              <span className="nr-weekly-label" aria-hidden="true">{row % 2 ? '' : day}</span>
              {Array.from({ length: PAGE }, (_, column) => {
                const i = column * 7 + row;
                const date = dates[i];
                const ms = days[date.key] || 0;
                return (
                  <div role="gridcell" key={date.key} aria-selected={selected === column}>
                    {i > last ? <span className="nr-weekly-future" aria-label="未到" /> : (
                      <button type="button" className="nr-weekly-cell" data-date={date.key} data-ms={ms}
                        data-level={colorLevel(ms)} tabIndex={focus === i ? 0 : -1}
                        aria-label={describe(date)} aria-current={date.key === today ? 'date' : undefined}
                        onMouseEnter={() => setHover(i)} onKeyDown={event => move(event, i)}
                        onFocus={() => { setHover(null); setCursor(i); }}
                        onBlur={() => setCursor(null)}
                        onClick={() => select(column)} />
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="nr-weekly-rowhead nr-weekly-detail">
        <span>{describe(inspected)}</span>
        <span className="nr-weekly-scale" aria-label="每日时长：未听、不足 15 分钟、15 分钟起、1 小时起、2 小时起">
          少{[0, 1, 2, 3, 4].map(n => <i key={n} data-level={n} />)}多
        </span>
      </div>
    </>
  );
}

export function WeeklyReport({ store }) {
  const { days, failed } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const today = useToday();
  const calendar = useMemo(() => {
    const start = monday(new Date(today + 'T12:00:00'));
    return Array.from({ length: WEEKS * 7 }, (_, i) => {
      const date = shiftDay(start, i - (WEEKS - 1) * 7);
      return { date, key: dayKey(date), label: weekDays[i % 7] };
    });
  }, [today]);
  const [week, setWeek] = useState(null);
  const found = calendar.findIndex(d => d.key === week);
  const index = found < 0 ? WEEKS - 1 : found / 7;
  const select = i => setWeek(i === WEEKS - 1 ? null : calendar[i * 7].key);
  const page = index < PAGE ? 0 : PAGE;
  const pageDates = calendar.slice(page * 7, (page + PAGE) * 7);
  const activeDays = pageDates.filter(d => d.key <= today && days[d.key]).length;
  const weekDates = calendar.slice(index * 7, index * 7 + 7);
  const times = weekDates.map(d => d.key > today ? 0 : days[d.key] || 0);
  const total = times.reduce((sum, n) => sum + n, 0);
  const max = Math.max(...times);
  const from = weekDates[0].date;
  const to = weekDates[6].date;
  return (
    <section className="nr-settings-panel nr-weekly" aria-label="听歌周报"
      onKeyDown={event => { if (event.code === 'Space') event.stopPropagation(); }}>
      <header className="nr-settings-head nr-weekly-rowhead">
        <div>
          <h2>听歌周报</h2>
          <p>仅在本机保留近 52 周的每日播放时长，不记录歌名，不上传。</p>
        </div>
        <div className="nr-seg-pills" role="group" aria-label="查看周报">
          <button className="nr-seg-btn" disabled={!index} onClick={() => select(index - 1)}>上一周</button>
          <button className="nr-seg-btn" disabled={index === WEEKS - 1} onClick={() => select(WEEKS - 1)}>本周</button>
          <button className="nr-seg-btn" disabled={index === WEEKS - 1} onClick={() => select(index + 1)}>下一周</button>
        </div>
      </header>
      {failed && <p role="alert">无法读写本机周报，新时长暂存在内存中，退出后可能丢失。</p>}
      <div className="nr-settings-card nr-weekly-summary">
        <div className="nr-weekly-stats">
          <h3 aria-live="polite">{from.getFullYear()}年{monthDay(from)} 至 {to.getFullYear() !== from.getFullYear() && `${to.getFullYear()}年`}{monthDay(to)}</h3>
          <strong className="nr-weekly-total" data-ms={total} aria-label={`听歌总时长 ${duration(total)}`}>
            {duration(total).split(' ').map((part, i) => /^\d+$/.test(part)
              ? <b key={i}>{part}</b> : <span key={i}>{part}</span>)}
          </strong>
          <p>{total ? `听了 ${times.filter(Boolean).length} 天，${weekDays[times.indexOf(max)]}听得最久` : '这一周还没有听歌记录'}</p>
        </div>
        <ol className="nr-weekly-bars" aria-label="一周每日播放时长">
          {weekDates.map(({ key, label }, i) => (
            <li key={key} className="nr-weekly-bar" data-date={key} data-ms={times[i]}
              aria-label={`${label} ${key > today ? '未到' : duration(times[i])}`} aria-current={key === today ? 'date' : undefined}>
              <span>{times[i] ? duration(times[i], true) : '—'}</span>
              <div><i style={{ height: times[i] ? `max(3px, ${100 * times[i] / max}%)` : 0 }} /></div>
              {label}
            </li>
          ))}
        </ol>
      </div>
      <div className="nr-settings-card">
        <div className="nr-weekly-rowhead">
          <h3>听歌日历 <small>{activeDays ? `这 26 周听了 ${activeDays} 天` : '从第一次播放开始记录'}</small></h3>
          <div className="nr-seg-pills" role="group" aria-label="日历范围">
            {[['此前 26 周', 0], ['最近 26 周', PAGE]].map(([label, start]) => (
              <button key={label} aria-pressed={page === start} className={'nr-seg-btn' + (page === start ? ' is-on' : '')}
                onClick={() => { if (page !== start) select(start + PAGE - 1); }}>{label}</button>
            ))}
          </div>
        </div>
        <ListeningCalendar key={calendar[page * 7].key} dates={pageDates}
          days={days} today={today} selected={index - page} select={column => select(page + column)} />
      </div>
      <p className="nr-settings-note">按本地时间从周一统计到周日。倍速播放按实际经过的时间算，暂停、缓冲和拖动进度不计时。</p>
    </section>
  );
}
