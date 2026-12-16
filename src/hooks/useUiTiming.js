import { useEffect, useLayoutEffect, useState } from 'react';

// Delay progress only. A different request or a result invalidates it immediately.
export function useDelayedProgress(key) {
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => setShown(key), 180);
    return () => {
      clearTimeout(timer);
      setShown(null);
    };
  }, [key]);
  return Boolean(key && shown === key);
}

// Keep only the visual layer for the CSS exit. Callers release focus and
// listeners on close, and mark the departing layer inert.
export function usePanelPresence(open) {
  const [retained, setRetained] = useState(false);
  useLayoutEffect(() => {
    if (open) {
      setRetained(true);
      return;
    }
    if (!retained) return;
    if (!window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setRetained(false);
      return;
    }
    const timer = setTimeout(() => setRetained(false), 160);
    return () => clearTimeout(timer);
  }, [open, retained]);
  return open || retained;
}
