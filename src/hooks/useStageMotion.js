import { useSyncExternalStore } from 'react';

const query = '(prefers-reduced-motion: reduce)';
const reduced = typeof window !== 'undefined' && window.matchMedia?.(query);

function subscribe(notify) {
  reduced?.addEventListener?.('change', notify);
  document.addEventListener('visibilitychange', notify);
  return () => {
    reduced?.removeEventListener?.('change', notify);
    document.removeEventListener('visibilitychange', notify);
  };
}

// Interrupt in-flight Web Animations too, not only future CSS transitions.
const enabled = () => document.visibilityState !== 'hidden' &&
  !(reduced || window.matchMedia?.(query))?.matches;

export function useStageMotion() {
  return useSyncExternalStore(subscribe, enabled, () => false);
}
