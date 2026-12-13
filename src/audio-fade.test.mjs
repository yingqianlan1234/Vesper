import test from 'node:test';
import assert from 'node:assert/strict';
import { runSmoothFadeIn } from './audio-prefs.js';

function fakeClock(t, { hidden = false, reduced = false } = {}) {
  const pending = new Map();
  let id = 0;
  const globals = {
    requestAnimationFrame: cb => (pending.set(++id, cb), id),
    cancelAnimationFrame: k => pending.delete(k),
    matchMedia: () => ({ matches: reduced }),
    document: { hidden },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  return pending;
}

test('a replaced fade cannot finish or write volume over the current fade', t => {
  const pending = fakeClock(t);
  const audio = { volume: 1 };
  let finishedOld = 0;
  let finishedCurrent = 0;
  const cancelOld = runSmoothFadeIn(audio, 0.9, true, 140, () => finishedOld++);
  const old = pending.get(1);
  cancelOld();
  assert.equal(pending.size, 0);
  runSmoothFadeIn(audio, 0.4, true, 140, () => finishedCurrent++);
  const quiet = audio.volume;
  assert(quiet < 0.1);
  old(performance.now() + 200);
  assert.equal(audio.volume, quiet);
  assert.equal(finishedOld, 0);
  const current = pending.get(2);
  pending.delete(2);
  current(performance.now() + 200);
  assert.equal(audio.volume, 0.4);
  assert.equal(finishedCurrent, 1);
  assert.equal(pending.size, 0);
});

for (const mode of ['hidden', 'reduced']) {
  test(`${mode} playback applies the target without scheduling an animation`, t => {
    const pending = fakeClock(t, { [mode]: true });
    const audio = { volume: 1 };
    let finished = 0;
    runSmoothFadeIn(audio, 0.32, true, 140, () => finished++);
    assert.equal(audio.volume, 0.32);
    assert.equal(finished, 1);
    assert.equal(pending.size, 0);
  });
}
