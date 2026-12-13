import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  customPlaylistPayload,
  loadCustomPlaylistCache,
  sanitizeCustomPlaylistsList,
  saveCustomPlaylists,
} from '../custom-playlists.js';

// Size of the compact UTF-8 payload sent to custom_playlists_storage.rs (MAX_BYTES).
const MAX_DISK_BYTES = 2 * 1024 * 1024;
const TOO_LARGE = '改动后歌单总大小超过 2 MiB，原歌单未改动。请缩减备份内容或先移出部分曲目。';
const CACHE_FAILED = '无法写入歌单恢复缓存，原歌单未改动。请检查本地存储后重试。';

const payloadByteLength = playlists =>
  new TextEncoder().encode(JSON.stringify(customPlaylistPayload(playlists))).byteLength;

const fitsOnDisk = playlists => payloadByteLength(playlists) <= MAX_DISK_BYTES;

const STORAGE_NOTICES = {
  saving: { message: '正在写入本机歌单文件…' },
  'read-error': {
    message: '无法读取本机歌单文件，暂时不覆盖它。可以重试，或先导出当前可见的歌单。',
    error: true,
    retryable: true,
  },
  'write-error': {
    message: '本机歌单写入失败，改动仍保留在恢复缓存。可以重试保存，或先导出备份。',
    error: true,
    retryable: true,
  },
  'oversize-cache': {
    message: '缓存中的歌单超过 2 MiB，未覆盖本机歌单文件。可先导出备份，再删减到限制内。',
    error: true,
  },
};

export function useCustomPlaylistPersistence({ canCustomPlaylistsStorage, desktop }) {
  const [initial] = useState(loadCustomPlaylistCache);
  const [customPlaylists, setCustomPlaylists] = useState(initial.playlists);
  const customPlaylistsRef = useRef(initial.playlists);
  const [storagePhase, setStoragePhase] = useState(canCustomPlaylistsStorage ? 'loading' : 'ready');
  const sync = useRef({
    mounted: false,
    readId: 0,
    ready: !canCustomPlaylistsStorage,
    pending: initial.pendingDisk,
    revision: 0,
    chain: Promise.resolve(),
  });

  const showList = useCallback(list => {
    customPlaylistsRef.current = list;
    setCustomPlaylists(list);
  }, []);

  const queueWrite = useCallback(list => {
    const state = sync.current;
    const revision = ++state.revision;
    setStoragePhase('saving');

    const done = state.chain.then(async () => {
      if (!state.mounted || revision !== state.revision) return 'superseded';
      try {
        const result = await desktop.customPlaylistsSave(customPlaylistPayload(list));
        if (result?.saved !== true) throw new Error('No save acknowledgement');
      } catch {
        if (!state.mounted || revision !== state.revision) return 'superseded';
        setStoragePhase('write-error');
        return 'failed';
      }
      if (!state.mounted || revision !== state.revision) return 'superseded';

      // An older completion must not clear the journal for a newer edit.
      state.pending = false;
      saveCustomPlaylists(list);
      setStoragePhase('ready');
      return 'saved';
    });
    state.chain = done;
    return done;
  }, [desktop]);

  const readDisk = useCallback(async () => {
    const state = sync.current;
    const readId = ++state.readId;
    state.ready = false;
    setStoragePhase('loading');
    const isCurrent = () => state.mounted && readId === state.readId;

    try {
      const result = await desktop.customPlaylistsLoad();
      if (!isCurrent()) return;
      const missing = result?.status === 'empty';
      const readable = result?.status === 'ok' && Array.isArray(result?.data?.playlists);
      // A missing file may be initialized, but do not overwrite an unreadable file.
      if (!missing && !readable) throw new Error('Unreadable playlist file');
      state.ready = true;

      const cached = customPlaylistsRef.current;
      if (state.pending || (missing && cached.length > 0)) {
        // An empty pending snapshot still records an intentional deletion.
        if (!fitsOnDisk(cached)) {
          setStoragePhase('oversize-cache');
          return;
        }
        state.pending = true;
        saveCustomPlaylists(cached, undefined, { pendingDisk: true });
        void queueWrite(cached);
        return;
      }

      const list = readable ? sanitizeCustomPlaylistsList(result.data.playlists) : [];
      showList(list);
      saveCustomPlaylists(list);
      setStoragePhase('ready');
    } catch {
      if (isCurrent()) {
        state.ready = false;
        setStoragePhase('read-error');
      }
    }
  }, [desktop, queueWrite, showList]);

  useEffect(() => {
    const state = sync.current;
    state.mounted = true;
    if (canCustomPlaylistsStorage) void readDisk();
    else state.ready = true;
    return () => {
      state.mounted = false;
      state.readId++;
      state.revision++;
    };
  }, [canCustomPlaylistsStorage, readDisk]);

  const commitCustomPlaylists = list => {
    if (canCustomPlaylistsStorage && !sync.current.ready) {
      return { error: '歌单文件尚未读到。请等待加载或在歌单提示中重试，原歌单未改动。' };
    }
    if (canCustomPlaylistsStorage) {
      const nextBytes = payloadByteLength(list);
      if (nextBytes > MAX_DISK_BYTES) {
        const currentBytes = payloadByteLength(customPlaylistsRef.current);
        if (currentBytes > MAX_DISK_BYTES && nextBytes < currentBytes) {
          if (!saveCustomPlaylists(list, undefined, { pendingDisk: true })) {
            return { error: CACHE_FAILED };
          }
          sync.current.pending = true;
          showList(list);
          setStoragePhase('oversize-cache');
          return { done: Promise.resolve('oversize') };
        }
        return { error: TOO_LARGE };
      }
    }
    if (!saveCustomPlaylists(list, undefined, { pendingDisk: canCustomPlaylistsStorage })) {
      return { error: CACHE_FAILED };
    }

    sync.current.pending = canCustomPlaylistsStorage;
    showList(list);
    return {
      done: canCustomPlaylistsStorage ? queueWrite(list) : Promise.resolve('saved'),
    };
  };

  const retryStorage = useCallback(() => {
    if (storagePhase === 'read-error') return readDisk();
    if (storagePhase === 'write-error' && sync.current.ready && sync.current.pending) {
      return queueWrite(customPlaylistsRef.current);
    }
  }, [queueWrite, readDisk, storagePhase]);

  const customPlaylistStorage = useMemo(() => {
    const notice = STORAGE_NOTICES[storagePhase];
    return notice ? { ...notice, onRetry: notice.retryable ? retryStorage : null } : null;
  }, [retryStorage, storagePhase]);

  return { customPlaylists, customPlaylistsRef, commitCustomPlaylists, customPlaylistStorage };
}
