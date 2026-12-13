import test from 'node:test';
import assert from 'node:assert/strict';
import { createListeningDays, dayKey, monday, shiftDay, LISTENING_DAYS_KEY } from './listening-days.js';

function fixture(t, start = new Date(2026, 11, 13, 12)) {
  t.mock.timers.enable({ apis: ['Date'], now: start.getTime() });
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  globalThis.document = new EventTarget();
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.document; delete globalThis.window; });
  const audio = Object.assign(new EventTarget(), {
    src: 'local://private-track', currentTime: 37, playbackRate: 1, readyState: 4, paused: false,
  });
  const storage = {
    data: null,
    getItem(key) { assert.equal(key, LISTENING_DAYS_KEY); return this.data; },
    setItem(key, value) {
      assert.equal(key, LISTENING_DAYS_KEY);
      if (this.fail) throw Error('quota');
      this.data = value;
    },
  };
  const store = createListeningDays(() => storage);
  const detach = store.attach(audio);
  const emit = name => audio.dispatchEvent(new Event(name));
  function tick(ms, advance = ms * audio.playbackRate / 1000, event = 'timeupdate') {
    time += ms;
    t.mock.timers.tick(ms);
    audio.currentTime += advance;
    emit(event);
  }
  return { audio, storage, store, emit, tick, detach, today: dayKey(start) };
}

test('不补恢复位置；倍速计真实用时，暂停、缓冲、拖动与跳变不计，结束尾段仅一次', t => {
  const { audio, emit, tick, storage, today, detach } = fixture(t);
  tick(2000, 0);
  emit('playing');
  tick(1000);
  audio.playbackRate = 2;
  emit('ratechange');
  tick(2000);
  audio.paused = true;
  tick(125, 0.25, 'pause');
  tick(30000, 0);
  audio.paused = false;
  emit('playing');
  tick(500);
  audio.readyState = 2;
  emit('waiting');
  tick(30000, 0);
  audio.readyState = 4;
  emit('playing');
  audio.seeking = true;
  emit('seeking');
  tick(5000, 100);
  audio.seeking = false;
  emit('seeked');
  tick(1000, -55);
  tick(1000, 60);
  audio.playbackRate = 0.75;
  emit('ratechange');
  tick(1000);
  tick(500, 0.375, 'ended');
  emit('pause');
  detach();
  assert.deepEqual(JSON.parse(storage.data), { [today]: 5125 });
  tick(1000);
  assert.deepEqual(createListeningDays(() => storage).getSnapshot().days, { [today]: 5125 });
});

test('后台稀疏进度继续计时，休眠、停滞和时钟跳变不补计，切源不串时长', t => {
  const { audio, emit, tick, storage, today } = fixture(t);
  emit('playing');
  tick(1000);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(JSON.parse(storage.data), { [today]: 1000 });
  tick(60000);
  assert.deepEqual(JSON.parse(storage.data), { [today]: 61000 });
  tick(120000);
  tick(10000, 0);
  t.mock.timers.tick(300000);
  tick(1000);
  audio.src = 'https://example.invalid/new';
  emit('emptied');
  tick(5000);
  emit('playing');
  tick(1500);
  window.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(JSON.parse(storage.data), { [today]: 62500 });
});

test('星期日跨到周一，按本地午夜拆分；保留 52 个自然周', t => {
  const start = new Date(2026, 11, 13, 23, 59, 59, 600);
  const { emit, tick, storage } = fixture(t, start);
  const old = monday(shiftDay(start, -7 * 51));
  const kept = dayKey(shiftDay(old, 7));
  storage.data = JSON.stringify({ [dayKey(old)]: 999, [kept]: 555 });
  emit('playing');
  tick(1000);
  emit('pause');
  assert.deepEqual(JSON.parse(storage.data), { [kept]: 555, '2026-12-13': 400, '2026-12-14': 600 });
  assert.equal(dayKey(monday(new Date(2027, 0, 1))), '2026-12-28');
});

test('自然日跨夏令时不按 24 小时硬切', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const spring = new Date(2026, 2, 8);
    const fall = new Date(2026, 10, 1);
    assert.equal(shiftDay(spring, 1) - spring, 23 * 3600000);
    assert.equal(shiftDay(fall, 1) - fall, 25 * 3600000);
    assert.equal(dayKey(monday(fall)), '2026-10-26');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('写盘失败保留增量，恢复后与磁盘合并一次，不覆盖不可解析的旧记录', t => {
  const { emit, tick, storage, store, today } = fixture(t);
  storage.fail = true;
  emit('playing');
  tick(5000);
  assert.deepEqual(store.getSnapshot(), { failed: true, days: { [today]: 5000 } });
  storage.fail = false;
  storage.data = 'bad';
  tick(5000);
  assert.equal(storage.data, 'bad');
  storage.data = JSON.stringify({ [today]: 2000 });
  tick(1000);
  emit('pause');
  emit('ended');
  assert.deepEqual(store.getSnapshot(), { failed: false, days: { [today]: 13000 } });
  assert.deepEqual(JSON.parse(storage.data), { [today]: 13000 });
});
