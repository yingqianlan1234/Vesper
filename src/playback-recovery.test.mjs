import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isAudioStreamBroken,
  clampResumePosition,
  createRecoveryTracker,
  resetRecoveryTracker,
  canRecordAutoRecovery,
  recordAutoRecovery,
  shouldTriggerStallRecovery,
} from './playback-recovery.js';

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
