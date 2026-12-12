// Mirrors MAX_QUEUE in src-tauri/src/local_library.rs.
const MAX_SAVED_TRACKS = 1000;

export function localQueueSnapshot(tracks, selectedIndex, position) {
  const index = Math.max(0, Math.min(selectedIndex ?? 0, tracks.length - 1));
  const centered = index - Math.floor(MAX_SAVED_TRACKS / 2);
  const start = Math.max(0, Math.min(centered, tracks.length - MAX_SAVED_TRACKS));
  return {
    ids: tracks.slice(start, start + MAX_SAVED_TRACKS).map(track => String(track.id)),
    index: index - start,
    position,
  };
}

export function resolveLocalQueue(ids, tracksById, snapshot) {
  const savedIndex = Number.isInteger(snapshot?.index) ? snapshot.index : 0;
  const tracks = [];
  let index = -1;
  for (const [originalIndex, id] of ids.entries()) {
    const track = tracksById.get(id);
    if (!track) continue;
    // Prefer the saved occurrence, then the next surviving track, then the previous one.
    if (index < 0 && originalIndex >= savedIndex) index = tracks.length;
    tracks.push(track);
  }
  if (!tracks.length) return null;
  if (index < 0) index = tracks.length - 1;
  const position = tracks[index].id === ids[savedIndex] && Number.isFinite(snapshot?.position)
    ? Math.max(0, snapshot.position)
    : 0;
  return { tracks, index, position };
}

export function createLocalQueueWriter(write, report) {
  let lastKey, latest;
  let chain = Promise.resolve();
  let failed = false;
  return payload => {
    const key = JSON.stringify(payload);
    if (key === (latest?.key ?? lastKey)) return chain;
    // Serialize IPC writes, dropping superseded requests that haven't started yet.
    const request = { key };
    latest = request;
    chain = chain.then(async () => {
      if (request !== latest) return;
      try {
        await write(payload);
        lastKey = key;
      } catch {
        lastKey = undefined; // Even an identical snapshot must be retried.
      }
      if (request !== latest) return;
      latest = null;
      const didFail = lastKey !== key;
      if (failed !== didFail) {
        failed = didFail;
        report(failed ? '本地播放队列保存失败，下次保存时将重试' : '');
      }
    });
    return chain;
  };
}
