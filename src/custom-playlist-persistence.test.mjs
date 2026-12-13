import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useCustomPlaylists } from './hooks/useCustomPlaylists.js';
import {
  CUSTOM_PLAYLISTS_STORAGE_KEY,
  loadCustomPlaylistCache,
  saveCustomPlaylists,
} from './custom-playlists.js';

const playlist = (id, tracks = []) => ({ id, name: id, createdAt: 1, updatedAt: 1, tracks });
const track = (id, name = '海') => ({
  provider: 'netease', id, name, artists: ['歌手'], album: '唱片', duration: 1000, addedAt: 1,
});
const payload = playlists => ({ version: 1, playlists });
const backup = playlists => ({ text: async () => JSON.stringify(payload(playlists)) });

async function scenario(fn) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  let api, root;
  const activeRef = { current: 'netease' };
  const mixedQueueRef = { current: null };
  const noop = () => {};
  async function mount(desktop, { strict = false } = {}) {
    function Harness() {
      api = useCustomPlaylists({
        canCustomPlaylistsStorage: true, desktop, activeRef, view: 'library', setView: noop,
        update: noop, mixedQueueRef, setMixedQueue: noop,
      });
      return null;
    }
    root = createRoot(document.getElementById('root'));
    const element = createElement(Harness);
    await act(async () => {
      root.render(strict ? createElement(StrictMode, null, element) : element);
    });
  }
  async function unmount() {
    if (!root) return;
    await act(async () => root.unmount());
    root = null;
  }
  try {
    await fn({ mount, unmount, get api() { return api; } });
  } finally {
    await unmount();
    dom.window.close();
    for (const key of ['window', 'document', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT']) {
      delete globalThis[key];
    }
  }
}

test('导入写盘失败不报成功；重启保留较新快照并可重试写盘', () => scenario(async h => {
  let disk = payload([playlist('原歌单')]);
  let failing = true;
  const desktop = {
    customPlaylistsLoad: async () => ({ status: 'ok', data: disk }),
    customPlaylistsSave: async data => {
      if (failing) throw new Error('模拟磁盘不可写');
      disk = data;
      return { saved: true };
    },
  };
  await h.mount(desktop, { strict: true });
  await act(async () => {
    await h.api.handleImportCustomPlaylists(backup([playlist('新歌单', [track(1)])]));
  });
  assert.equal(h.api.customImportStatus, '');
  assert.match(h.api.customPlaylistStorage?.message, /写入失败/);
  assert.equal(loadCustomPlaylistCache().pendingDisk, true);
  assert.deepEqual(disk.playlists.map(x => x.id), ['原歌单']);

  await h.unmount();
  await h.mount(desktop);
  assert.deepEqual(h.api.customPlaylists.map(x => x.id), ['新歌单', '原歌单']);
  assert.match(h.api.customPlaylistStorage?.message, /写入失败/);

  failing = false;
  await act(async () => { await h.api.customPlaylistStorage.onRetry(); });
  assert.deepEqual(disk.playlists.map(x => x.id), ['新歌单', '原歌单']);
  assert.equal(h.api.customPlaylistStorage, null);
  assert.equal(loadCustomPlaylistCache().pendingDisk, false);
}));

test('超过 2 MiB 的合并导入被拒绝，不改现有歌单也不写磁盘', () => scenario(async h => {
  const original = [playlist('原歌单')];
  let saves = 0;
  await h.mount({
    customPlaylistsLoad: async () => ({ status: 'ok', data: payload(original) }),
    customPlaylistsSave: async () => { saves++; return { saved: true }; },
  });
  const incoming = Array.from({ length: 10 }, (_, p) =>
    playlist(`大歌单${p}`, Array.from({ length: 1000 }, (_, i) => track(p * 1000 + i + 1, '歌'.repeat(120))))
  );
  await act(async () => { await h.api.handleImportCustomPlaylists(backup(incoming)); });
  assert.match(h.api.customImportStatus, /超过 2 MiB.*原歌单未改动/);
  assert.deepEqual(h.api.customPlaylists, original);
  assert.deepEqual(loadCustomPlaylistCache(), { playlists: original, pendingDisk: false });
  assert.equal(saves, 0);
}));

test('删除最后一个歌单写失败后，空快照仍能恢复，不复活旧歌单', () => scenario(async h => {
  let failing = true;
  let disk = payload([playlist('待删除')]);
  const desktop = {
    customPlaylistsLoad: async () => ({ status: 'ok', data: disk }),
    customPlaylistsSave: async data => {
      if (failing) throw new Error('模拟磁盘不可写');
      disk = data;
      return { saved: true };
    },
  };
  await h.mount(desktop);
  await act(async () => h.api.handleDeleteCustomPlaylist('待删除'));
  assert.deepEqual(loadCustomPlaylistCache(), { playlists: [], pendingDisk: true });
  await h.unmount();
  await h.mount(desktop);
  assert.deepEqual(h.api.customPlaylists, []);
  failing = false;
  await act(async () => { await h.api.customPlaylistStorage.onRetry(); });
  assert.deepEqual(disk.playlists, []);
  assert.equal(loadCustomPlaylistCache().pendingDisk, false);
}));

test('在磁盘状态未知时不覆盖；读取重试后有效的空文件不复活旧缓存', () => scenario(async h => {
  saveCustomPlaylists([playlist('旧缓存')]);
  let diskReadable = false;
  let saves = 0;
  await h.mount({
    customPlaylistsLoad: async () => diskReadable ? { status: 'ok', data: payload([]) } : { status: 'invalid' },
    customPlaylistsSave: async () => { saves++; return { saved: true }; },
  });
  assert.match(h.api.customPlaylistStorage?.message, /无法读取/);
  assert.deepEqual(h.api.customPlaylists.map(x => x.id), ['旧缓存']);
  await act(async () => {
    assert.match(h.api.handleCreateCustomPlaylist('新增').error, /尚未读到/);
  });
  assert.equal(saves, 0);
  diskReadable = true;
  await act(async () => { await h.api.customPlaylistStorage.onRetry(); });
  assert.deepEqual(h.api.customPlaylists, []);
  assert.equal(saves, 0);
}));

test('旧的保存成功不能清掉较新且失败的恢复快照', () => scenario(async h => {
  let firstResult;
  const writes = [];
  await h.mount({
    customPlaylistsLoad: async () => ({ status: 'ok', data: payload([]) }),
    customPlaylistsSave: data => {
      writes.push(data);
      return writes.length === 1
        ? new Promise(resolve => { firstResult = resolve; })
        : Promise.reject(new Error('第二次无法写入'));
    },
  });
  await act(async () => { h.api.handleCreateCustomPlaylist('第一张'); });
  assert.equal(writes.length, 1);
  await act(async () => { h.api.handleCreateCustomPlaylist('第二张'); });
  assert.equal(writes.length, 1, '写盘按顺序进行');
  await act(async () => { firstResult({ saved: true }); });
  assert.equal(writes.length, 2);
  assert.match(h.api.customPlaylistStorage?.message, /写入失败/);
  const cache = loadCustomPlaylistCache();
  assert.equal(cache.pendingDisk, true);
  assert.deepEqual(cache.playlists.map(x => x.name), ['第二张', '第一张']);
}));

test('恢复缓存不可写时不接受编辑，不会伪报成功', () => scenario(async h => {
  let writes = 0;
  const disk = [playlist('原始')];
  await h.mount({
    customPlaylistsLoad: async () => ({ status: 'ok', data: payload(disk) }),
    customPlaylistsSave: async () => { writes++; return { saved: true }; },
  });
  const previous = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: key => previous.getItem(key),
    setItem() { throw new Error('模拟 WebView 缓存配额不足'); },
  };
  await act(async () => {
    assert.match(h.api.handleCreateCustomPlaylist('新歌单').error, /恢复缓存.*原歌单未改动/);
  });
  assert.deepEqual(h.api.customPlaylists, disk);
  assert.equal(writes, 0);
  assert.ok(previous.getItem(CUSTOM_PLAYLISTS_STORAGE_KEY));
}));

test('导入只有收到写盘确认后才显示成功', () => scenario(async h => {
  let confirmWrite, importing;
  await h.mount({
    customPlaylistsLoad: async () => ({ status: 'empty' }),
    customPlaylistsSave: () => new Promise(resolve => { confirmWrite = resolve; }),
  });
  await act(async () => {
    importing = h.api.handleImportCustomPlaylists(backup([playlist('新歌单', [track(1)])]));
  });
  assert.equal(h.api.customImportStatus, '');
  assert.match(h.api.customPlaylistStorage?.message, /正在写入/);
  await act(async () => { confirmWrite({ saved: true }); await importing; });
  assert.match(h.api.customImportStatus, /已导入 1 个歌单、新增 1 首曲目/);
  assert.equal(loadCustomPlaylistCache().pendingDisk, false);
}));

test('只有旧版缓存、没有歌单文件时仍可自动迁移', () => scenario(async h => {
  const old = [playlist('旧版歌单', [track(1)])];
  globalThis.localStorage.setItem(CUSTOM_PLAYLISTS_STORAGE_KEY, JSON.stringify(old));
  let disk;
  await h.mount({
    customPlaylistsLoad: async () => ({ status: 'empty' }),
    customPlaylistsSave: async data => { disk = data; return { saved: true }; },
  });
  assert.deepEqual(disk, payload(old));
  assert.deepEqual(loadCustomPlaylistCache(), { playlists: old, pendingDisk: false });
}));

test('超过 2 MiB 的旧缓存允许逐步删减歌单，降至限制内后恢复写盘', () => scenario(async h => {
  const oversized = Array.from({ length: 6 }, (_, p) =>
    playlist(`超大歌单${p}`, Array.from({ length: 1000 }, (_, i) => track(p * 1000 + i + 1, '歌'.repeat(120))))
  );
  saveCustomPlaylists(oversized, undefined, { pendingDisk: true });
  let diskWrites = 0;
  let lastDisk = null;
  await h.mount({
    customPlaylistsLoad: async () => ({ status: 'empty' }),
    customPlaylistsSave: async data => {
      diskWrites++;
      lastDisk = data;
      return { saved: true };
    },
  });
  assert.match(h.api.customPlaylistStorage?.message, /超过 2 MiB/);
  assert.equal(diskWrites, 0);

  // 删除第一张后仍超 2 MiB，但严格缩小，应允许逐步删减并保留恢复缓存
  await act(async () => {
    const res = h.api.handleDeleteCustomPlaylist(h.api.customPlaylists[0].id);
    assert.equal(res?.error, undefined);
  });
  assert.equal(h.api.customPlaylists.length, 5);
  assert.equal(diskWrites, 0);

  // 继续删减直至降到 2 MiB 以内后，自动写盘成功
  while (h.api.customPlaylists.length > 2) {
    await act(async () => {
      h.api.handleDeleteCustomPlaylist(h.api.customPlaylists[0].id);
    });
  }
  assert.equal(h.api.customPlaylists.length, 2);
  assert.ok(diskWrites >= 1);
  assert.equal(lastDisk.playlists.length, 2);
  assert.equal(h.api.customPlaylistStorage, null);
}));
