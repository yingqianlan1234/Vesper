import { useRef, useState } from 'react';
import { useCustomPlaylistPersistence } from './useCustomPlaylistPersistence.js';
import {
  createCustomPlaylist,
  renameCustomPlaylist,
  deleteCustomPlaylist,
  addTrackToCustomPlaylist,
  addTracksToCustomPlaylist,
  MAX_CUSTOM_PLAYLIST_TRACKS,
  removeTrackFromCustomPlaylist,
  exportCustomPlaylistsJson,
  importCustomPlaylistsJson,
  customTrackKey,
} from '../custom-playlists.js';

export function useCustomPlaylists({
  canCustomPlaylistsStorage,
  desktop,
  activeRef,
  view,
  setView,
  update,
  mixedQueueRef,
  setMixedQueue,
}) {
  const [pickerTrack, setPickerTrack] = useState(null);
  const [pickerBusyId, setPickerBusyId] = useState(null);
  const [pickerError, setPickerError] = useState('');

  const {
    customPlaylists,
    customPlaylistsRef,
    commitCustomPlaylists,
    customPlaylistStorage,
  } = useCustomPlaylistPersistence({ canCustomPlaylistsStorage, desktop });
  const [activeCustomPlaylistId, setActiveCustomPlaylistId] = useState(null);
  const [customPlaylistFilter, setCustomPlaylistFilter] = useState('');
  const [customPlaylistNotice, setCustomPlaylistNotice] = useState('');
  const [renamingCustomPlaylist, setRenamingCustomPlaylist] = useState(false);
  const [renameCustomDraft, setRenameCustomDraft] = useState('');
  const [confirmDeleteCustom, setConfirmDeleteCustom] = useState(false);
  const [customImportStatus, setCustomImportStatus] = useState('');

  const importAttempt = useRef(0);

  const openPlaylistPicker = track => {
    if (pickerBusyId != null || !track) return;
    if (Array.isArray(track)) {
      if (!track.length || !track.every(customTrackKey)) return;
    } else if (!['netease', 'qqmusic', 'local'].includes(track.provider)) {
      return;
    }
    setPickerError('');
    setPickerTrack(track);
  };

  const handleCreateCustomPlaylist = rawName => {
    const res = createCustomPlaylist(customPlaylistsRef.current, rawName);
    if (res.error) return res;
    const { error } = commitCustomPlaylists(res.playlists);
    if (error) return { error };
    setActiveCustomPlaylistId(res.created.id);
    setCustomPlaylistFilter('');
    setCustomPlaylistNotice(`已创建本机歌单「${res.created.name}」`);
    setRenamingCustomPlaylist(false);
    setConfirmDeleteCustom(false);
    if (view !== 'library') setView('library');
    return res;
  };

  const handleOpenCustomPlaylist = playlistId => {
    setActiveCustomPlaylistId(playlistId);
    setCustomPlaylistFilter('');
    setCustomPlaylistNotice('');
    setRenamingCustomPlaylist(false);
    setConfirmDeleteCustom(false);
    if (view !== 'library') setView('library');
  };

  const handleRenameCustomPlaylist = rawName => {
    if (!activeCustomPlaylistId) return { error: '未选中本机歌单' };
    const res = renameCustomPlaylist(customPlaylistsRef.current, activeCustomPlaylistId, rawName);
    if (res.error) {
      setCustomPlaylistNotice(res.error);
      return res;
    }
    const { error } = commitCustomPlaylists(res.playlists);
    if (error) {
      setCustomPlaylistNotice(error);
      return { error };
    }
    if (mixedQueueRef.current?.playlistId === activeCustomPlaylistId) {
      const nextMq = { ...mixedQueueRef.current, playlistName: res.renamed.name };
      mixedQueueRef.current = nextMq;
      setMixedQueue(nextMq);
    }
    setRenamingCustomPlaylist(false);
    setCustomPlaylistNotice(`已重命名为「${res.renamed.name}」`);
    return res;
  };

  const handleDeleteCustomPlaylist = playlistId => {
    const target = customPlaylistsRef.current.find(p => p.id === playlistId);
    const res = deleteCustomPlaylist(customPlaylistsRef.current, playlistId);
    if (!res.deleted) return;
    const { error } = commitCustomPlaylists(res.playlists);
    if (error) {
      if (activeCustomPlaylistId) setCustomPlaylistNotice(error);
      else update(activeRef.current, { message: error });
      return;
    }
    if (activeCustomPlaylistId === playlistId) {
      setActiveCustomPlaylistId(null);
      setConfirmDeleteCustom(false);
      setCustomPlaylistNotice('');
    } else if (target) {
      setCustomPlaylistNotice(`已删除本机歌单「${target.name}」`);
    }
  };

  const handleAddTrackToCustom = (playlistId, track) => {
    if (Array.isArray(track)) {
      const target = customPlaylistsRef.current.find(p => p.id === playlistId);
      if (!target) {
        setPickerError('未找到目标歌单');
        return;
      }
      return addBatchToCustom(customPlaylistsRef.current, target, track);
    }
    const res = addTrackToCustomPlaylist(customPlaylistsRef.current, playlistId, track);
    if (res.error) {
      setPickerError(res.error);
      return;
    }
    if (res.duplicate) {
      setPickerError('该歌曲已在这个本机歌单中');
      return;
    }
    const { error } = commitCustomPlaylists(res.playlists);
    if (error) {
      setPickerError(error);
      return;
    }
    const target = res.playlists.find(p => p.id === playlistId);
    const note = target ? `已加入本机歌单「${target.name}」` : '已加入本机歌单';
    if (activeCustomPlaylistId === playlistId) setCustomPlaylistNotice(note);
    else update(activeRef.current, { message: note });
    setPickerTrack(null);
    setPickerError('');
  };

  const handleCreateAndAddCustom = (rawName, track) => {
    const created = createCustomPlaylist(customPlaylistsRef.current, rawName);
    if (created.error) return created;
    if (Array.isArray(track)) return addBatchToCustom(created.playlists, created.created, track, true);
    const added = addTrackToCustomPlaylist(created.playlists, created.created.id, track);
    if (added.error) return added;
    const { error } = commitCustomPlaylists(added.playlists);
    if (error) return { error };
    const note = `已新建「${created.created.name}」并收入 1 首歌曲`;
    update(activeRef.current, { message: note });
    setPickerTrack(null);
    setPickerError('');
    return added;
  };

  const addBatchToCustom = (list, target, tracks, created = false) => {
    const result = addTracksToCustomPlaylist(list, target.id, tracks);
    const { addedCount, skippedCount, limitReached } = result;
    const action = created ? '已新建' : '本机歌单';
    const limitNote = limitReached ? ` · 已达 ${MAX_CUSTOM_PLAYLIST_TRACKS} 首上限` : '';
    const note = `${action}「${target.name}」 · 已加入 ${addedCount} 首 · 跳过重复 ${skippedCount} 首${limitNote}`;
    if (!addedCount) {
      const error = skippedCount || limitReached ? note : '歌曲信息不完整，无法加入';
      setPickerError(error);
      return { ...result, error };
    }
    const { error } = commitCustomPlaylists(result.playlists);
    if (error) {
      setPickerError(error);
      return { ...result, error };
    }
    if (activeCustomPlaylistId) setCustomPlaylistNotice(note);
    else update(activeRef.current, { message: note });
    setPickerTrack(null);
    setPickerError('');
    return result;
  };

  const handleRemoveTrackFromCustom = (playlistId, track) => {
    const key = track.customKey || customTrackKey(track);
    if (!key) return;
    const res = removeTrackFromCustomPlaylist(customPlaylistsRef.current, playlistId, key);
    if (!res.removed) return;
    const { error } = commitCustomPlaylists(res.playlists);
    setCustomPlaylistNotice(error || `已从本机歌单移出「${track.name}」`);
  };

  const handleExportCustomPlaylists = () => {
    const json = exportCustomPlaylistsJson(customPlaylistsRef.current);
    try {
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vesper-playlists-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setCustomImportStatus('已导出本机跨源歌单 JSON 备份');
      if (activeCustomPlaylistId) setCustomPlaylistNotice('已导出本机跨源歌单 JSON 备份');
    } catch {
      setCustomImportStatus('导出备份失败，请重试');
    }
  };

  const handleImportCustomPlaylists = async file => {
    if (!file) return;
    const attempt = ++importAttempt.current;
    setCustomImportStatus('');
    try {
      const text = await file.text();
      if (attempt !== importAttempt.current) return;
      const res = importCustomPlaylistsJson(text, customPlaylistsRef.current);
      if (res.error) {
        setCustomImportStatus(res.error);
        return;
      }
      if (!res.addedPlaylists && !res.addedTracks) {
        setCustomImportStatus('备份内曲目已全部存在，未产生重复新增');
        return;
      }
      const { error, done } = commitCustomPlaylists(res.playlists);
      if (error) {
        setCustomImportStatus(error);
        return;
      }
      const status = await done;
      if (attempt === importAttempt.current && status === 'saved') {
        setCustomImportStatus(`已导入 ${res.addedPlaylists} 个歌单、新增 ${res.addedTracks} 首曲目`);
      }
      // Pending/failed writes remain visible in the shared storage notice.
    } catch {
      if (attempt === importAttempt.current) setCustomImportStatus('无法读取所选备份文件');
    }
  };

  const activeCustomPlaylist = activeCustomPlaylistId
    ? customPlaylists.find(p => p.id === activeCustomPlaylistId) || null
    : null;
  const customTotalTracks = customPlaylists.reduce((sum, pl) => sum + pl.tracks.length, 0);

  return {
    pickerTrack,
    setPickerTrack,
    pickerBusyId,
    setPickerBusyId,
    pickerError,
    setPickerError,
    customPlaylists,
    activeCustomPlaylistId,
    setActiveCustomPlaylistId,
    customPlaylistFilter,
    setCustomPlaylistFilter,
    customPlaylistNotice,
    setCustomPlaylistNotice,
    renamingCustomPlaylist,
    setRenamingCustomPlaylist,
    renameCustomDraft,
    setRenameCustomDraft,
    confirmDeleteCustom,
    setConfirmDeleteCustom,
    customImportStatus,
    customPlaylistStorage,
    activeCustomPlaylist,
    customTotalTracks,
    openPlaylistPicker,
    handleCreateCustomPlaylist,
    handleOpenCustomPlaylist,
    handleRenameCustomPlaylist,
    handleDeleteCustomPlaylist,
    handleAddTrackToCustom,
    handleCreateAndAddCustom,
    handleRemoveTrackFromCustom,
    handleExportCustomPlaylists,
    handleImportCustomPlaylists,
  };
}
