import { useDelayedProgress, usePanelPresence } from '../hooks/useUiTiming.js';
import React, { memo, useId } from 'react';
import { Icon } from './Icons.jsx';
import { splitHighlightParts } from '../search-suggest.js';

const KIND_ICON = {
  song: 'song',
  artist: 'artist',
  album: 'album',
  playlist: 'queue',
  history: 'history',
};

const KIND_LABEL = {
  song: '歌曲',
  artist: '歌手',
  album: '专辑',
  playlist: '歌单',
  history: '历史',
};

export const SearchBox = memo(function SearchBox({
  variant = 'top',
  aggregate, toggleAggregate,
  activeProvider,
  query,
  setQuery,
  inputRef,
  inert = false,
  onSubmit,
  isFocused = false,
  onFocusSearch,
  onCloseSearch,
  suggestItems = [],
  suggestLoading = false,
  activeIndex = -1,
  setActiveIndex,
  onSelectSuggestion,
  onCompositionStart,
  onCompositionEnd,
  onClearHistory,
  hasHistory = false,
}) {
  const listId = useId();
  const isLocal = activeProvider === 'local';
  const placeholder = isLocal ? '筛选本地歌曲、歌手、专辑' : '搜索歌曲、歌手';
  const sourceLabel = activeProvider.startsWith('plugin:') ? '当前音源' : activeProvider === 'netease' ? '网易云' : 'QQ 音乐';
  const scope = variant === 'top' && !isLocal ? '搜索' + sourceLabel : '';
  const submitLabel = isLocal ? '筛选' : '搜索';
  const formClass = variant === 'empty' ? 'empty-search' : 'nr-top-search';
  const trimmed = String(query || '').trim();
  const showingHistory = isFocused && !trimmed && suggestItems.length > 0;
  const showLoading = useDelayedProgress(isFocused && suggestLoading && !suggestItems.length && trimmed);
  const showPanel = isFocused && (suggestItems.length > 0 || showLoading);
  const present = usePanelPresence(showPanel);

  const handleKeyDown = e => {
    if (e.key === 'Escape') {
      if (isFocused) {
        e.preventDefault();
        e.stopPropagation();
        onCloseSearch?.();
        inputRef?.current?.blur?.();
      }
      return;
    }
    if (!suggestItems.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex?.(prev => (prev + 1) % suggestItems.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex?.(prev => (prev <= 0 ? suggestItems.length - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeIndex >= 0 && suggestItems[activeIndex]) {
      e.preventDefault();
      onSelectSuggestion?.(suggestItems[activeIndex]);
    }
  };

  return (
    <div
      className={'nr-search-host is-' + variant + (isFocused ? ' is-spotlight' : '')}
      onBlur={e => {
        if (isFocused && !e.currentTarget.contains(e.relatedTarget)) {
          onCloseSearch?.();
        }
      }}
    >
      <form
        className={formClass}
        onSubmit={e => {
          onSubmit?.(e);
        }}
        inert={inert}
      >
        <Icon name="search" className="nr-icon nr-search-ico" />
        {!aggregate && scope && <span className="nr-search-scope">{sourceLabel}</span>}
        <input
          ref={inputRef}
          value={query}
          role="combobox"
          aria-expanded={showPanel}
          aria-controls={showPanel ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={
            showPanel && activeIndex >= 0 && suggestItems[activeIndex]
              ? `${listId}-opt-${activeIndex}`
              : undefined
          }
          onFocus={() => onFocusSearch?.(variant)}
          onChange={e => {
            if (!isFocused) onFocusSearch?.(variant);
            setQuery(e.target.value);
          }}
          onCompositionStart={onCompositionStart}
          onCompositionEnd={onCompositionEnd}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-description={aggregate ? '搜索全部在线音源' : scope || undefined}
        />
        {isFocused && query && (
          <button
            type="button"
            className="nr-search-clear"
            aria-label="清空搜索词"
            title="清空"
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              setQuery('');
              inputRef?.current?.focus?.();
            }}
          >
            <Icon name="close" className="nr-icon is-xs" />
          </button>
        )}
        {!isLocal && (
          <button
            type="button"
            className="aggregate-toggle"
            aria-pressed={aggregate}
            aria-label="搜索全部在线音源"
            title={aggregate ? '切回当前音源' : '搜索全部在线音源'}
            onClick={toggleAggregate}
          >
            <Icon name={aggregate ? 'checkCircle' : 'layers'} className="nr-icon is-xs" />
            <span>全部</span>
          </button>
        )}
        <button type="submit" aria-label={submitLabel}>
          {submitLabel}
        </button>
      </form>

      {present && (
        <div inert={!showPanel}
          id={listId}
          className="nr-suggest-panel"
          role="listbox"
          aria-label="搜索联想"
          onMouseDown={e => e.preventDefault()}
        >
          {showingHistory && (
            <div className="nr-suggest-head">
              <span>最近搜索</span>
              {hasHistory && onClearHistory && (
                <button
                  type="button"
                  className="nr-suggest-clear-history"
                  onClick={() => onClearHistory()}
                >
                  清空
                </button>
              )}
            </div>
          )}

          {suggestItems.map((item, idx) => {
            const selected = idx === activeIndex;
            const iconName = KIND_ICON[item.kind] || 'search';
            const kindText = KIND_LABEL[item.kind] || '';
            const parts = splitHighlightParts(item.text, trimmed);
            return (
              <button
                key={`${item.kind}:${item.query}:${idx}`}
                id={`${listId}-opt-${idx}`}
                type="button"
                role="option"
                aria-selected={selected}
                className={'nr-suggest-item' + (selected ? ' is-selected' : '')}
                onMouseEnter={() => setActiveIndex?.(idx)}
                onClick={() => onSelectSuggestion?.(item)}
              >
                <span className="nr-suggest-ico" aria-hidden="true">
                  <Icon name={iconName} className="nr-icon is-xs" />
                </span>
                <span className="nr-suggest-main">
                  <span className="nr-suggest-text">
                    {parts.map((part, pIdx) =>
                      part.hit ? (
                        <mark key={pIdx} className="nr-suggest-mark">
                          {part.text}
                        </mark>
                      ) : (
                        <React.Fragment key={pIdx}>{part.text}</React.Fragment>
                      )
                    )}
                  </span>
                  {item.sub && <span className="nr-suggest-sub">{item.sub}</span>}
                </span>
                {kindText && item.kind !== 'history' && (
                  <span className="nr-suggest-kind">{kindText}</span>
                )}
              </button>
            );
          })}

          {showLoading && (
            <div className="nr-suggest-empty" role="status">
              搜索中…
            </div>
          )}
        </div>
      )}
    </div>
  );
});
