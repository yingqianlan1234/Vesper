import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAudioStreamBroken,
  clampResumePosition,
  createRecoveryTracker,
  resetRecoveryTracker,
  canRecordAutoRecovery,
  recordAutoRecovery,
  canReseekBufferedAudio,
  watchPlaybackClock,
  shouldTriggerStallRecovery,
} from './playback-recovery.js';

test('前后台互斥计时，快速切换复用未完成的等待，宿主失败回退，停止后不再唤醒', async t => {
  const win = new EventTarget();
  const doc = new EventTarget();
  let focused = true;
  doc.hidden = false;
  doc.hasFocus = () => focused;
  const timers = new Set();
  const waits = [];
  const globals = {
    window: win, document: doc,
    setInterval: cb => {
      const timer = { cb };
      timers.add(timer);
      return timer;
    },
    clearInterval: timer => timers.delete(timer),
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  let checks = 0;
  const stop = watchPlaybackClock(() => checks++, 2000,
    () => new Promise((resolve, reject) => waits.push({ resolve, reject })));
  assert.equal(timers.size, 1);
  assert.equal(waits.length, 0);
  focused = false;
  win.dispatchEvent(new Event('blur'));
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 0);
  assert.equal(waits.length, 1);
  doc.hidden = false;
  focused = true;
  win.dispatchEvent(new Event('focus'));
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 1);
  focused = false;
  win.dispatchEvent(new Event('blur'));
  assert.equal(timers.size, 0);
  assert.equal(waits.length, 1);
  const before = checks;
  waits.shift().resolve();
  await Promise.resolve();
  assert.equal(checks, before + 1);
  assert.equal(waits.length, 1);
  focused = true;
  win.dispatchEvent(new Event('focus'));
  const resumed = checks;
  waits.shift().resolve();
  await Promise.resolve();
  assert.equal(checks, resumed, '回到前台后忽略迟到的后台计时');
  assert.equal(waits.length, 0);
  assert.equal(timers.size, 1);
  focused = false;
  win.dispatchEvent(new Event('blur'));
  waits.shift().reject(Error('host unavailable'));
  await Promise.resolve();
  assert.equal(timers.size, 1);
  assert.equal(waits.length, 0);
  [...timers][0].cb();
  assert.equal(checks, resumed + 1);
  stop();
  win.dispatchEvent(new Event('blur'));
  assert.equal(timers.size, 0);
  assert.equal(waits.length, 0);
});

test('isAudioStreamBroken 识别错误标记、audio.error 与 NETWORK_NO_SOURCE', () => {
  const makeAudio = (src, extra = {}) => ({
    error: null,
    networkState: 1,
    getAttribute: name => (name === 'src' ? src : null),
    ...extra,
  });

  assert.equal(isAudioStreamBroken(null, false), false);
  assert.equal(isAudioStreamBroken(makeAudio('https://a.mp3'), false), false);
  assert.equal(isAudioStreamBroken(makeAudio('https://a.mp3'), true), true);
  assert.equal(isAudioStreamBroken(makeAudio('https://a.mp3', { error: { code: 2 } }), false), true);
  assert.equal(isAudioStreamBroken(makeAudio('https://a.mp3', { networkState: 3 }), false), true);
  assert.equal(isAudioStreamBroken(makeAudio(null, { networkState: 3 }), false), false);
});

test('clampResumePosition 规范化非法位置并保留尾部 0.5s 余量', () => {
  assert.equal(clampResumePosition(-5, 200), 0);
  assert.equal(clampResumePosition(Number.NaN, 200), 0);
  assert.equal(clampResumePosition(42.5, 200), 42.5);
  assert.equal(clampResumePosition(199.9, 200), 199.5);
  assert.equal(clampResumePosition(80, Number.NaN), 80);
  assert.equal(clampResumePosition(80, 0.8), 80);
});

test('恢复计数器遵守单曲窗口次数上限、最小间隔与切歌重置', () => {
  const tracker = createRecoveryTracker();
  const opts = { maxAttempts: 2, windowMs: 60000, minGapMs: 1500 };

  assert.equal(canRecordAutoRecovery(tracker, 'netease:1', 1000, opts), true);
  assert.equal(recordAutoRecovery(tracker, 'netease:1', 1000, opts), 1);

  assert.equal(canRecordAutoRecovery(tracker, 'netease:1', 2000, opts), false);
  assert.equal(canRecordAutoRecovery(tracker, 'netease:1', 3000, opts), true);
  assert.equal(recordAutoRecovery(tracker, 'netease:1', 3000, opts), 2);

  assert.equal(canRecordAutoRecovery(tracker, 'netease:1', 10000, opts), false);
  assert.equal(canRecordAutoRecovery(tracker, 'netease:1', 64000, opts), true);

  assert.equal(canRecordAutoRecovery(tracker, 'qqmusic:MID1', 10000, opts), true);
  recordAutoRecovery(tracker, 'qqmusic:MID1', 10000, opts);
  assert.equal(tracker.key, 'qqmusic:MID1');
  assert.equal(tracker.attempts.length, 1);

  resetRecoveryTracker(tracker, 'netease:1');
  assert.equal(tracker.attempts.length, 0);
  assert.equal(canRecordAutoRecovery(tracker, 'netease:1', 10100, opts), true);
});

test('只在可定位且当前位置之后有足够缓存时尝试原位续播', () => {
  const ranges = (...items) => ({
    length: items.length,
    start: i => items[i][0],
    end: i => items[i][1],
  });
  const audio = {
    currentTime: 60, readyState: 3,
    buffered: ranges([0, 10], [55, 65]), seekable: ranges([0, 90]),
  };
  assert.equal(canReseekBufferedAudio(audio), true);
  for (const change of [
    { paused: true }, { ended: true }, { seeking: true }, { error: {} },
    { readyState: 2 }, { currentTime: 0 }, { currentTime: 30 }, { currentTime: 64.8 },
    { buffered: ranges() }, { seekable: ranges() }, { seekable: ranges([0, 55], [70, 90]) },
  ]) {
    assert.equal(canReseekBufferedAudio({ ...audio, ...change }), false, JSON.stringify(change));
  }
});

test('shouldTriggerStallRecovery 精准区分正常播放、拖动缓冲超时与长时卡死', () => {
  assert.equal(
    shouldTriggerStallRecovery({
      paused: true,
      ended: false,
      seeking: false,
      buffering: true,
      readyState: 1,
      currentTime: 10,
      lastTime: 10,
      lastProgressAt: 1000,
      seekAt: 0,
      now: 15000,
    }),
    false
  );

  assert.equal(
    shouldTriggerStallRecovery({
      paused: false,
      ended: false,
      seeking: false,
      buffering: false,
      readyState: 4,
      currentTime: 10.2,
      lastTime: 10,
      lastProgressAt: 1000,
      seekAt: 0,
      now: 15000,
    }),
    false
  );

  assert.equal(
    shouldTriggerStallRecovery({
      paused: false,
      ended: false,
      seeking: true,
      buffering: true,
      readyState: 2,
      currentTime: 50,
      lastTime: 50,
      lastProgressAt: 10000,
      seekAt: 10000,
      now: 14600,
      stallTimeoutMs: 7000,
      seekStallTimeoutMs: 4500,
    }),
    true
  );

  assert.equal(
    shouldTriggerStallRecovery({
      paused: false,
      ended: false,
      seeking: false,
      buffering: false,
      readyState: 2,
      currentTime: 50,
      lastTime: 50,
      lastProgressAt: 10000,
      seekAt: 0,
      now: 17100,
      stallTimeoutMs: 7000,
      seekStallTimeoutMs: 4500,
    }),
    true
  );
});
