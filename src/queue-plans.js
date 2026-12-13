// Tag one occurrence, not a song ID (or even a track object: repeated entries
// may share an object). Symbols are session-only and ignored by JSON/IPC.
const stopToken = Symbol('stopAfter');

export const isStop = (plan, track) => Boolean(plan && track?.[stopToken] === plan.token);

export function markStop(queue, index) {
  const track = queue.tracks[index];
  const plan = { token: Symbol(), name: track.name, provider: track.provider };
  const tracks = queue.tracks.slice();
  tracks[index] = { ...track, [stopToken]: plan.token };
  return { plan, queue: { ...queue, tracks } };
}

export function retainStop(track, hydrated) {
  return track?.[stopToken] ? { ...hydrated, [stopToken]: track[stopToken] } : hydrated;
}

export function sameTrack(track, song) {
  return Boolean(track && song && track.provider === song.provider && track.id === song.id);
}

// A single in-memory queue, never a replacement for a provider's saved queue.
// Capture only playback context, not stream URLs, credentials or audio elements.
export function interludeContext(prior, queue) {
  return {
    song: prior.song,
    generation: prior.identity,
    queue,
    position: prior.restoredProgress?.position ?? prior.position,
    autoplay: prior.wasPlaying,
  };
}
