import { useCallback, useSyncExternalStore } from 'react';

// Only the main WebView sleeps. Desktop lyrics and the media clock keep
// subscribing directly to the store, even while the player is in the tray.
export function useVisibleLyricIndex(store) {
  const subscribe = useCallback(notify => {
    if (!store) return () => {};
    const unsubscribe = store.subscribe(notify);
    document.addEventListener('visibilitychange', notify);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', notify);
    };
  }, [store]);
  // A stable -1 also unmounts the karaoke overlay and ensures re-centering
  // on return even if reduced motion is enabled or the track changed in hiding.
  return useSyncExternalStore(subscribe, () =>
    document.visibilityState === 'hidden' ? -1 : (store?.getSnapshot() ?? -1)
  );
}
