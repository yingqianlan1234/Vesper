import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalQueueWriter, localQueueSnapshot, resolveLocalQueue } from './local-queue-snapshot.js';

test('缺失前序曲目时按原曲目恢复，当前曲目缺失时选择下一首并从开头开始', () => {
  const ids = ['A', 'B', 'C'];
  const snapshot = { index: 1, position: 87 };
  const B = { id: 'B' }, C = { id: 'C' };
  assert.deepEqual(resolveLocalQueue(ids, new Map([['B', B], ['C', C]]), snapshot),
    { tracks: [B, C], index: 0, position: 87 });
  assert.deepEqual(resolveLocalQueue(ids, new Map([['C', C]]), snapshot),
    { tracks: [C], index: 0, position: 0 });
  const A = { id: 'A' };
  assert.deepEqual(resolveLocalQueue(ids, new Map([['A', A], ['C', C]]), snapshot),
    { tracks: [A, C], index: 1, position: 0 });
  assert.deepEqual(resolveLocalQueue(ids, new Map([['A', A]]), snapshot),
    { tracks: [A], index: 0, position: 0 });
  assert.equal(resolveLocalQueue(ids, new Map(), snapshot), null);
});

test('超长本地队列截取时保留当前曲目与进度', () => {
  const tracks = Array.from({ length: 1100 }, (_, index) => ({ id: index + 1 }));
  const snapshot = localQueueSnapshot(tracks, 1050, 87);
  assert.equal(snapshot.ids.length, 1000);
  assert.equal(snapshot.ids[snapshot.index], '1051');
  assert.equal(snapshot.position, 87);
});

test('本地队列写入失败后允许原样重试，清空不会被旧写入覆盖', async () => {
  const writes = [], reports = [];
  let release, fail = true;
  const save = createLocalQueueWriter(async data => {
    writes.push(data);
    if (fail) { fail = false; throw Error('disk'); }
    if (data.ids.length) await new Promise(resolve => { release = resolve; });
  }, value => reports.push(value));
  const old = { ids: ['a'], index: 0, position: 10 };
  const cleared = { ids: [], index: null, position: 0 };
  await save(old);
  assert.match(reports[0], /保存失败/);
  const pending = save(old);
  await Promise.resolve();
  const clearing = save(cleared);
  release();
  await Promise.all([pending, clearing]);
  assert.deepEqual(writes, [old, old, cleared]);
  await save(cleared);
  assert.deepEqual(writes, [old, old, cleared]);
  assert.equal(reports.at(-1), '');
  assert.equal(reports.length, 2);
});

test('进度正常保存不刷新错误提示，连续失败仅在恢复后清空一次', async () => {
  const reports = [], writes = [];
  const save = createLocalQueueWriter(async payload => {
    writes.push(payload.position);
    if (payload.position === 3) throw Error('disk');
  }, value => reports.push(value));
  const snapshot = position => ({ ids: ['a'], index: 0, position });
  await save(snapshot(1));
  await save(snapshot(2));
  assert.deepEqual(reports, []);
  await save(snapshot(3));
  await save(snapshot(3));
  assert.equal(reports.length, 1);
  await save(snapshot(2));
  await save(snapshot(4));
  assert.deepEqual(writes, [1, 2, 3, 3, 2, 4]);
  assert.equal(reports.length, 2);
  assert.equal(reports[1], '');
});

test('较旧的写入失败不能覆盖新进度，过时的等待任务直接跳过', async () => {
  const writes = [], reports = [];
  let rejectFirst;
  const save = createLocalQueueWriter(async payload => {
    writes.push(payload.position);
    if (payload.position === 1) await new Promise((_, reject) => { rejectFirst = reject; });
  }, value => reports.push(value));
  const first = save({ position: 1 });
  await Promise.resolve();
  const stale = save({ position: 2 });
  const latest = save({ position: 3 });
  rejectFirst(Error('disk'));
  await Promise.all([first, stale, latest]);
  assert.deepEqual(writes, [1, 3]);
  assert.deepEqual(reports, []);
});
