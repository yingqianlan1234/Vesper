import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SUGGEST_DEBOUNCE_MS,
  SUGGEST_MAX_ITEMS,
  normalizeSuggestItems,
  buildLocalSuggestions,
  createSuggestCache,
} from '../search-suggest.js';

export function useSearchSuggest({
  activeProvider,
  view,
  query,
  setQuery,
  search,
  searchHistory,
  localTracks,
  getProvider,
  latestRequest,
  overlayBlocking = false,
}) {
  const [searchFocus, setSearchFocus] = useState('off'); // 'off' | 'top' | 'empty'
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [compositionTick, setCompositionTick] = useState(0);

  const composingRef = useRef(false);
  const timerRef = useRef(null);
  const requestSeqRef = useRef(null);
  if (!requestSeqRef.current) requestSeqRef.current = latestRequest();
  const cacheRef = useRef(null);
  if (!cacheRef.current) cacheRef.current = createSuggestCache();
  const activeProviderRef = useRef(activeProvider);
  activeProviderRef.current = activeProvider;

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const closeSearchFocus = useCallback(() => {
    clearTimer();
    requestSeqRef.current?.next();
    composingRef.current = false;
    setSearchFocus('off');
    setActiveIndex(-1);
    setLoading(false);
  }, []);

  const openSearchFocus = useCallback(variant => {
    setSearchFocus(variant === 'empty' ? 'empty' : 'top');
    setActiveIndex(-1);
  }, []);

  useEffect(() => {
    if (view !== 'library' || overlayBlocking) {
      closeSearchFocus();
    }
  }, [view, overlayBlocking, closeSearchFocus]);

  useEffect(() => {
    closeSearchFocus();
  }, [activeProvider, closeSearchFocus]);

  useEffect(() => () => clearTimer(), []);

  useEffect(() => {
    if (searchFocus === 'off' || view !== 'library' || overlayBlocking) {
      clearTimer();
      setLoading(false);
      return undefined;
    }
    if (composingRef.current) return undefined;

    const trimmed = String(query || '').trim();
    const providerId = activeProvider;
    const token = requestSeqRef.current.next();

    if (!trimmed) {
      clearTimer();
      setLoading(false);
      const historyList = Array.isArray(searchHistory)
        ? searchHistory.map(term => ({
            kind: 'history',
            text: term,
            sub: '',
            query: term,
          }))
        : [];
      setItems(historyList);
      setActiveIndex(-1);
      return undefined;
    }

    if (providerId === 'local') {
      clearTimer();
      setLoading(false);
      setItems(buildLocalSuggestions(localTracks, trimmed, SUGGEST_MAX_ITEMS));
      setActiveIndex(-1);
      return undefined;
    }

    const cacheKey = `${providerId}:${trimmed.toLowerCase()}`;
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      clearTimer();
      setLoading(false);
      setItems(cached);
      setActiveIndex(-1);
      return undefined;
    }

    setLoading(false);
    setItems([]);
    setActiveIndex(-1);
    clearTimer();
    const debounceMs =
      typeof globalThis !== 'undefined' &&
      typeof globalThis.__VESPER_SUGGEST_DEBOUNCE_MS__ === 'number'
        ? globalThis.__VESPER_SUGGEST_DEBOUNCE_MS__
        : SUGGEST_DEBOUNCE_MS;

    const timer = setTimeout(async () => {
      timerRef.current = null;
      setLoading(true);
      try {
        const provider = await getProvider(providerId);
        if (typeof provider?.searchSuggest !== 'function') {
          if (requestSeqRef.current.isCurrent(token) && activeProviderRef.current === providerId) {
            setItems([]);
            setLoading(false);
          }
          return;
        }
        const payload = await provider.searchSuggest(trimmed).catch(() => ({ items: [] }));
        if (!requestSeqRef.current.isCurrent(token) || activeProviderRef.current !== providerId) {
          return;
        }
        const normalized = normalizeSuggestItems(payload, SUGGEST_MAX_ITEMS);
        cacheRef.current.set(cacheKey, normalized);
        setItems(normalized);
        setActiveIndex(-1);
      } catch {
        if (requestSeqRef.current.isCurrent(token) && activeProviderRef.current === providerId) {
          setItems([]);
        }
      } finally {
        if (requestSeqRef.current.isCurrent(token) && activeProviderRef.current === providerId) {
          setLoading(false);
        }
      }
    }, debounceMs);
    timer?.unref?.();
    timerRef.current = timer;

    return () => {
      clearTimer();
    };
  }, [
    searchFocus,
    view,
    overlayBlocking,
    query,
    activeProvider,
    searchHistory,
    localTracks,
    compositionTick,
    getProvider,
  ]);

  const onCompositionStart = useCallback(() => {
    composingRef.current = true;
    requestSeqRef.current.next();
    setLoading(false);
    setItems([]);
    setActiveIndex(-1);
    clearTimer();
  }, []);

  const onCompositionEnd = useCallback(() => {
    composingRef.current = false;
    setCompositionTick(t => t + 1);
  }, []);

  const selectSuggestion = useCallback(
    item => {
      const nextTerm = String(item?.query || item?.text || '').trim();
      closeSearchFocus();
      if (typeof document !== 'undefined') document.activeElement?.blur?.();
      if (!nextTerm) return;
      setQuery(nextTerm);
      void search(null, 1, nextTerm);
    },
    [closeSearchFocus, setQuery, search]
  );

  const submitSearch = useCallback(
    e => {
      closeSearchFocus();
      if (typeof document !== 'undefined') document.activeElement?.blur?.();
      void search(e);
    },
    [closeSearchFocus, search]
  );

  return {
    searchFocus,
    items,
    loading,
    activeIndex,
    setActiveIndex,
    openSearchFocus,
    closeSearchFocus,
    selectSuggestion,
    submitSearch,
    onCompositionStart,
    onCompositionEnd,
  };
}
