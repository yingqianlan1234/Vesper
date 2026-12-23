import { useState } from 'react';
import { aggregateSources, searchGroups } from '../aggregate-search.js';
import { loadSearchHistory, saveSearchHistory, clearSearchHistory } from '../utils/format.js';

export function useAggregateSearch({ plugins, capabilities, getProvider, workRef, ensurePlugin }) {
  const [enabled, setEnabled] = useState(false);
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState(() => loadSearchHistory('all'));
  const [results, setResults] = useState(null);

  function close() {
    setEnabled(false);
    setResults(null);
  }

  function run(term, retryId) {
    const groups = retryId ? results.groups : aggregateSources(plugins, capabilities);
    const pending = groups.filter(group => !retryId || group.id === retryId);
    for (const { id } of pending) if (id.startsWith('plugin:')) ensurePlugin(id);
    // 用本轮对象区分连续提交的相同关键词，重试只替换目标组。
    const request = {};
    setResults(prev => ({
      term,
      groups: (retryId ? prev.groups : groups).map(group =>
        retryId && group.id !== retryId ? group : { id: group.id, name: group.name, request }),
    }));
    void searchGroups(pending, term, getProvider, workRef, (id, patch) => {
      setResults(prev => {
        if (!prev?.groups.some(g => g.id === id && g.request === request)) return prev;
        return { ...prev, groups: prev.groups.map(g => g.id === id
          ? { id, name: g.name, ...patch } : g) };
      });
    });
  }

  function search(event, page, explicitTerm) {
    event?.preventDefault();
    const term = (explicitTerm ?? query).trim();
    if (!term) return;
    setQuery(term);
    setHistory(saveSearchHistory('all', term));
    run(term);
  }

  return {
    enabled, close, query, setQuery, search, history, results,
    open: value => { setQuery(value); setEnabled(true); },
    clearHistory: () => setHistory(clearSearchHistory('all')),
    retry: id => run(results.term, id),
  };
}
