import { useEffect, useRef, useState } from 'react';
import { resolveLocalQueue } from '../local-queue-snapshot.js';
import { normalizeLocalTrack } from '../utils/format.js';
import { clearLocalCoverCache, setLocalCoverFetcher } from '../local-cover-cache.js';

/**
 * 封装 P2-B 本地音乐曲库状态、目录管理、分页扫描、队列恢复与内嵌封面 fetcher 生命周期。
 */
export function useLocalLibrary({
  canLocalLibrary,
  canLocalCover,
  capabilities,
  local,
  workRef,
  update,
  songRef,
  pendingPlay,
  setSong,
  setRestoredProgress,
  setLyricStatus,
  loadLyricsFor,
  localSaved,
  errorText,
}) {
  const [localFolders, setLocalFolders] = useState([]);
  const localFoldersRef = useRef([]);
  const [localActiveFolderId, setLocalActiveFolderId] = useState(null);
  const localActiveFolderRef = useRef(null);
  const [localTotal, setLocalTotal] = useState(0);
  const [localHasMore, setLocalHasMore] = useState(false);
  const [localTruncated, setLocalTruncated] = useState(false);
  const [localUnavailableIds, setLocalUnavailableIds] = useState([]);
  const [localBusy, setLocalBusy] = useState(false);
  const [tracksById] = useState(() => new Map());
  const localTracksRef = useRef([]);
  const localInitRef = useRef({ started: false, ready: false });

  // 注册或注销本地内嵌封面按需拉取函数
  useEffect(() => {
    if (!canLocalCover) {
      setLocalCoverFetcher(null);
      return undefined;
    }
    const fetcher = id => local.getCover(id);
    setLocalCoverFetcher(fetcher);
    return () => setLocalCoverFetcher(null);
  }, [canLocalCover, local]);

  const applyLocalView = (
    allTracks,
    folderId = localActiveFolderRef.current,
    term = workRef.current.local.query,
    extraPatch = {}
  ) => {
    const searchQuery = String(term || '').trim();
    const clean = searchQuery.toLowerCase();
    const visible = !folderId && !clean ? allTracks : allTracks.filter(track =>
      (!folderId || track.folderId === folderId) && (!clean || (track.searchText || '').includes(clean))
    );
    const folderObj = folderId ? localFoldersRef.current.find(f => f.id === folderId) : null;
    update('local', {
      songs: visible,
      query: term ?? '',
      searchQuery,
      title: folderObj ? folderObj.name : '全部本地歌曲',
      ...extraPatch,
    });
  };

  const publishLocalTracks = extraPatch => {
    localTracksRef.current = [...tracksById.values()];
    applyLocalView(localTracksRef.current, undefined, undefined, extraPatch);
  };

  const loadLocalTracksPage = async (offset = 0, limit = 100) => {
    const page = await local.getTracks({ offset, limit });
    if (offset === 0) tracksById.clear();
    const items = Array.isArray(page?.tracks) ? page.tracks : [];
    for (const raw of items) {
      const track = normalizeLocalTrack(raw);
      if (track && !tracksById.has(track.id)) tracksById.set(track.id, track);
    }
    const hasMore = Boolean(page?.hasMore && tracksById.size > offset);
    setLocalTotal(Number(page?.total) || tracksById.size);
    setLocalHasMore(hasMore);
    return hasMore;
  };

  const restoreLocalQueue = async hasMore => {
    if (!capabilities?.local?.persistQueue || !local?.getQueue) return;
    const initialSize = tracksById.size;
    try {
      const savedQueue = await local.getQueue();
      const ids = Array.isArray(savedQueue?.ids) ? savedQueue.ids.map(String) : [];
      if (!ids.length) return;
      while (hasMore && ids.some(id => !tracksById.has(id))) {
        hasMore = await loadLocalTracksPage(tracksById.size, 200);
      }
      // A track chosen while pages loaded takes precedence over the disk snapshot.
      if (workRef.current.local.queue || localSaved.current.cleared) return;
      const resolved = resolveLocalQueue(ids, tracksById, savedQueue);
      if (!resolved) return;
      const { tracks, index, position } = resolved;
      const restoredQueue = {
        source: 'local',
        tracks,
        index,
        provider: 'local',
        accountId: 'local',
      };
      localSaved.current.position = position;
      update('local', { queue: restoredQueue });
      if (!songRef.current && !pendingPlay.current) {
        const track = tracks[index];
        const duration = (track.duration || 0) / 1000;
        localSaved.current.resume = { id: track.id, position };
        songRef.current = track;
        setSong(track);
        setRestoredProgress({ position, duration });
        if (capabilities.local?.getLyrics) {
          setLyricStatus('loading');
          loadLyricsFor(
            track,
            () => true,
            () => setLyricStatus('error'),
            local,
            position
          );
        }
        update('local', { message: '已恢复本地播放进度，点击播放继续' });
      }
    } catch {
      // 仍可浏览恢复过程中读取到的曲目。
    } finally {
      if (tracksById.size !== initialSize) publishLocalTracks();
    }
  };

  const scanAndReloadLocal = async () => {
    const scanRes = await local.scan();
    clearLocalCoverCache();
    setLocalTruncated(Boolean(scanRes?.truncated));
    const unavailable = Array.isArray(scanRes?.unavailableFolderIds)
      ? scanRes.unavailableFolderIds
      : [];
    setLocalUnavailableIds(unavailable);
    const hasMore = await loadLocalTracksPage();
    let message = '';
    if (unavailable.length && scanRes?.truncated) {
      message = '部分文件夹暂不可用，且本地曲库已达到 5,000 首上限';
    } else if (unavailable.length) {
      message = `有 ${unavailable.length} 个本地文件夹暂不可用，请检查磁盘或路径`;
    } else if (scanRes?.truncated) {
      message = '本地曲库已达到 5,000 首扫描上限，其余文件未计入';
    }
    publishLocalTracks({ message });
    return hasMore;
  };

  const initLocalLibrary = async () => {
    if (!canLocalLibrary || localInitRef.current.started) return;
    localInitRef.current.started = true;
    setLocalBusy(true);
    try {
      const folders = (await local.getFolders()) || [];
      localFoldersRef.current = folders;
      setLocalFolders(folders);
      if (folders.length > 0) {
        await restoreLocalQueue(await scanAndReloadLocal());
      } else {
        clearLocalCoverCache();
        tracksById.clear();
        localTracksRef.current = [];
        setLocalTotal(0);
        setLocalHasMore(false);
        applyLocalView([], null, '');
      }
      localInitRef.current.ready = true;
    } catch (e) {
      localInitRef.current.ready = true;
      update('local', { message: errorText(e) });
    } finally {
      setLocalBusy(false);
    }
  };

  const pickLocalFolder = async () => {
    if (!canLocalLibrary || localBusy) return;
    setLocalBusy(true);
    update('local', { message: '' });
    try {
      const picked = await local.pickFolder();
      if (!picked) return;
      const folders = (await local.getFolders()) || [];
      localFoldersRef.current = folders;
      setLocalFolders(folders);
      await scanAndReloadLocal();
      localInitRef.current.ready = true;
    } catch (e) {
      update('local', { message: errorText(e) });
    } finally {
      setLocalBusy(false);
    }
  };

  const removeLocalFolder = async folderId => {
    if (!canLocalLibrary || localBusy) return;
    setLocalBusy(true);
    try {
      await local.removeFolder(folderId);
      const folders = (await local.getFolders()) || [];
      localFoldersRef.current = folders;
      setLocalFolders(folders);
      if (localActiveFolderRef.current === folderId) {
        localActiveFolderRef.current = null;
        setLocalActiveFolderId(null);
      }
      if (folders.length > 0) {
        await scanAndReloadLocal();
      } else {
        clearLocalCoverCache();
        tracksById.clear();
        localTracksRef.current = [];
        setLocalTotal(0);
        setLocalHasMore(false);
        setLocalTruncated(false);
        setLocalUnavailableIds([]);
        applyLocalView([], null, workRef.current.local.query, { message: '' });
      }
    } catch (e) {
      update('local', { message: errorText(e) });
    } finally {
      setLocalBusy(false);
    }
  };

  const scanLocalLibrary = async () => {
    if (!canLocalLibrary || localBusy) return;
    setLocalBusy(true);
    try {
      await scanAndReloadLocal();
    } catch (e) {
      update('local', { message: errorText(e) });
    } finally {
      setLocalBusy(false);
    }
  };

  const selectLocalFolder = (folderId, term) => {
    localActiveFolderRef.current = folderId;
    setLocalActiveFolderId(folderId);
    applyLocalView(localTracksRef.current, folderId, term);
  };

  const loadMoreLocalTracks = async () => {
    if (!canLocalLibrary || localBusy || !localHasMore) return;
    setLocalBusy(true);
    try {
      await loadLocalTracksPage(tracksById.size);
      publishLocalTracks();
    } catch (e) {
      update('local', { message: errorText(e) });
    } finally {
      setLocalBusy(false);
    }
  };

  return {
    localFolders,
    localFoldersRef,
    localActiveFolderId,
    localActiveFolderRef,
    localTotal,
    localHasMore,
    localTruncated,
    localUnavailableIds,
    localBusy,
    localTracksRef,
    localInitRef,
    applyLocalView,
    initLocalLibrary,
    pickLocalFolder,
    removeLocalFolder,
    scanLocalLibrary,
    selectLocalFolder,
    loadMoreLocalTracks,
  };
}
