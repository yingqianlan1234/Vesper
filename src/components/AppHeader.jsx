import './PluginSettings.css';
import { ActionMenu } from './ActionMenu.jsx';
import React, { memo, useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Icon } from './Icons.jsx';
import { SearchBox } from './SearchBox.jsx';

function isTauriRuntime() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.__TAURI_INTERNALS__?.metadata?.currentWindow
  );
}

const PROVIDER_LABELS = {
  netease: '网易云',
  qqmusic: 'QQ 音乐',
  local: '本地',
};

export const AppHeader = memo(function AppHeader({
  capabilities,
  platformFlavor,
  canLocalLibrary,
  hasCustomPlaylist,
  isListLoading,
  view,
  libraryVisible = view === 'library',
  setView,
  activeProvider,
  switchProvider,
  homeTheme,
  songs,
  recommendLists,
  search,
  aggregate, toggleAggregate, resultsVisible,
  searchInput,
  query,
  setQuery,
  isSearchFocused = false,
  onFocusSearch,
  onCloseSearch,
  suggestItems = [],
  suggestLoading = false,
  suggestActiveIndex = -1,
  setSuggestActiveIndex,
  onSelectSuggestion,
  onSearchCompositionStart,
  onSearchCompositionEnd,
  searchHistory = [],
  onClearHistory,
  profile,
  identityUnknown,
  qqIssue,
  accountBusy,
  restore,
  login,
  logout,
  updateAttention = false,
  updateHint = '',
}) {
  const accountName = qqIssue ? '暂未验证' : identityUnknown ? '身份未知' : profile?.nickname || '';
  const refreshText = identityUnknown ? '刷新账号' : (accountName || '账号') + ' · 刷新';
  const signedIn = !!(profile || identityUnknown);

  const [tunerOpen, setTunerOpen] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const tunerRef = useRef(null);
  const triggerRef = useRef(null);
  const hasCustomTitlebar = isTauriRuntime() && capabilities?.desktop?.customTitlebar === true;
  const canUseQq = capabilities?.qqmusic?.available !== false;

  const currentProviderLabel =
    activeProvider === 'qqmusic' && platformFlavor.qqmusic === 'mock'
      ? 'QQ 模拟'
      : PROVIDER_LABELS[activeProvider] || capabilities[activeProvider]?.label || '网易云';

  const providerOptions = [
    { id: 'netease', label: '网易云' },
    ...(canUseQq ? [{ id: 'qqmusic', label: platformFlavor.qqmusic === 'mock' ? 'QQ 模拟' : 'QQ 音乐' }] : []),
    ...Object.entries(capabilities).filter(([id]) => id.startsWith('plugin:')).map(([id, p]) => ({ id, label:p.label })),
    ...(canLocalLibrary ? [{ id: 'local', label: '本地' }] : []),
  ];

  // 来源面板浮在顶栏下方；Esc 只关面板，不再同时离开歌词舞台。
  useEffect(() => {
    if (!tunerOpen) return undefined;
    const onPointerDown = e => {
      if (tunerRef.current && !tunerRef.current.contains(e.target)) {
        setTunerOpen(false);
      }
    };
    const onKeyDown = e => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      e.preventDefault();
      setTunerOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [tunerOpen]);

  // 同步窗口最大化状态（仅 Tauri 桌面运行时）
  useEffect(() => {
    if (!hasCustomTitlebar) return undefined;
    let disposed = false;
    let resizeVersion = 0;
    let unlisten = null;
    try {
      const win = getCurrentWindow();
      const syncMaximized = () => {
        const version = ++resizeVersion;
        win
          ?.isMaximized?.()
          .then(max => {
            if (!disposed && version === resizeVersion) setIsMaximized(Boolean(max));
          })
          .catch(() => {});
      };
      syncMaximized();
      win
        ?.onResized?.(() => {
          syncMaximized();
        })
        .then(fn => {
          if (disposed) fn?.();
          else unlisten = fn;
        })
        .catch(() => {});
    } catch {}
    return () => {
      disposed = true;
      if (typeof unlisten === 'function') unlisten();
    };
  }, [hasCustomTitlebar]);

  const handleDragStart = e => {
    if (!hasCustomTitlebar || e.button !== 0 || e.detail > 1) return;
    if (e.target.closest('button,input,select,form,a,[role="button"],.nr-brand-tuner,.nr-top-search,.nr-account-cluster,.nr-win-controls')) {
      return;
    }
    try {
      void getCurrentWindow().startDragging();
    } catch {}
  };

  const handleHeaderDoubleClick = e => {
    if (!hasCustomTitlebar) return;
    if (e.target.closest('button,input,select,form,a,[role="button"],.nr-brand-tuner,.nr-top-search,.nr-account-cluster,.nr-win-controls')) {
      return;
    }
    try {
      void getCurrentWindow().toggleMaximize();
    } catch {}
  };

  const handleSelectProvider = nextId => {
    setTunerOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
    switchProvider(nextId);
    if (view !== 'library') {
      setView('library');
    }
  };

  return (
    <header
      className="topbar"
      data-maximized={hasCustomTitlebar && isMaximized}
      onMouseDown={handleDragStart}
      onDoubleClick={handleHeaderDoubleClick}
    >
      <div className="nr-top-left">
        <div
          ref={tunerRef}
          onBlur={e => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setTunerOpen(false);
          }}
          className="nr-brand-tuner"
          data-expanded={tunerOpen ? 'true' : 'false'}
        >
          <button
            type="button"
            className="brand nr-tuner-trigger"
            ref={triggerRef}
            aria-expanded={tunerOpen}
            aria-controls="nr-source-options"
            aria-label={`Vesper，当前来源 ${currentProviderLabel}，点击切换来源`}
            title="点击展开切换音乐来源"
            onClick={() => setTunerOpen(v => !v)}
          >
            <Icon name="vesper" className="nr-icon nr-tuner-star" />
            <span className="nr-tuner-brand">Vesper</span>
            <span className="nr-tuner-sep" aria-hidden="true">·</span>
            <span key={activeProvider} className="nr-tuner-current">{currentProviderLabel}</span>
            <Icon name="chevronDown" className="nr-icon is-xs nr-tuner-chev" />
          </button>

          <div
            id="nr-source-options"
            inert={!tunerOpen}
            className="nr-tuner-drawer provider-switch"
            role="group"
            aria-label="浏览平台"
          >
            <div className="nr-tuner-drawer-inner">
              {providerOptions.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  className={opt.id.startsWith('plugin:') ? 'nr-tuner-opt plugin-opt' : 'nr-tuner-opt'}
                  aria-pressed={activeProvider === opt.id}
                  onClick={() => handleSelectProvider(opt.id)}
                >
                  <Icon name={opt.id === 'local' ? 'folder' : opt.id === 'qqmusic' ? 'song' : 'cloud'} />
                  {opt.label}
                  {activeProvider === opt.id && <Icon name="checkCircle" className="nr-icon is-sm" />}
                </button>
              ))}
            </div>
          </div>
        </div>

        {!libraryVisible && (
          <button
            type="button"
            className="nr-top-back"
            onClick={() => setView('library')}
            aria-label="返回音乐库"
            title="返回音乐库 (Esc)"
          >
            <Icon name="arrowLeft" className="nr-icon is-xs" />
            <span>返回曲库</span>
          </button>
        )}
      </div>

      <div className="nr-top-center">
        {libraryVisible &&
          (resultsVisible || homeTheme || hasCustomPlaylist || songs.length > 0 || recommendLists !== null || isListLoading || (activeProvider === 'local' && query)) && (
          <SearchBox
          aggregate={aggregate} toggleAggregate={toggleAggregate}
            variant="top"
            activeProvider={activeProvider}
            query={query}
            setQuery={setQuery}
            inputRef={searchInput}
            inert={view !== 'library'}
            onSubmit={search}
            isFocused={isSearchFocused}
            onFocusSearch={onFocusSearch}
            onCloseSearch={onCloseSearch}
            suggestItems={suggestItems}
            suggestLoading={suggestLoading}
            activeIndex={suggestActiveIndex}
            setActiveIndex={setSuggestActiveIndex}
            onSelectSuggestion={onSelectSuggestion}
            onCompositionStart={onSearchCompositionStart}
            onCompositionEnd={onSearchCompositionEnd}
            onClearHistory={onClearHistory}
            hasHistory={Array.isArray(searchHistory) && searchHistory.length > 0}
          />
        )}
      </div>

      <div className="nr-top-right">
        {activeProvider !== 'local' && !activeProvider.startsWith('plugin:') && (
          <div className="nr-account-cluster">
            {(activeProvider === 'netease' || capabilities[activeProvider].login) &&
              (signedIn ? (
                <>
                  {qqIssue?.offerLogin && (
                    <button type="button" className="account is-login" disabled={accountBusy} onClick={login}>
                      重新授权
                    </button>
                  )}
                  <ActionMenu key={activeProvider} className="account-name" keepMounted disabled={accountBusy}
                    label={`${accountName || '账号'} · 账号操作`} trigger={accountName || '账号'}>
                    <button type="button" className="account-refresh" disabled={accountBusy}
                      onClick={() => restore()}>{refreshText}</button>
                    {(activeProvider === 'netease' || capabilities[activeProvider].logout) && (
                      <button type="button" className="is-danger" disabled={accountBusy} onClick={logout}>
                        {identityUnknown ? '退出本机账号' : '退出'}
                      </button>
                    )}
                  </ActionMenu>
                </>
              ) : (
                <button
                  type="button"
                  className="account is-login"
                  disabled={accountBusy}
                  onClick={login}
                >
                  {accountBusy
                    ? '账号处理中…'
                    : activeProvider === 'qqmusic'
                      ? platformFlavor.qqmusic === 'mock'
                        ? '进入模拟账号'
                        : '扫码登录 QQ 音乐'
                      : '扫码登录'}
                </button>
              ))}

          </div>
        )}

        <button
          type="button"
          className={'nr-top-settings-btn' + (view === 'settings' ? ' is-active' : '')}
          aria-label={updateHint ? `设置（${updateHint}）` : '设置'}
          title={updateHint ? `设置（${updateHint}）` : '设置'}
          aria-pressed={view === 'settings'}
          disabled={view === 'settings'}
          onClick={() => setView('settings')}
        >
          <Icon name="settings" className="nr-icon is-sm" />
          <span className="lw-dot" data-on={updateAttention ? 'true' : 'false'} aria-hidden="true" />
        </button>

        {hasCustomTitlebar && (
          <div className="nr-win-controls" role="group" aria-label="窗口控制">
            <button
              type="button"
              className="nr-win-btn"
              aria-label="最小化窗口"
              title="最小化"
              onClick={() => {
                try {
                  void getCurrentWindow().minimize();
                } catch {}
              }}
            >
              <Icon name="winMin" className="nr-icon is-xs" />
            </button>
            <button
              type="button"
              className="nr-win-btn"
              aria-label={isMaximized ? '还原窗口' : '最大化窗口'}
              title={isMaximized ? '向下还原' : '最大化'}
              onClick={() => {
                try {
                  void getCurrentWindow().toggleMaximize();
                } catch {}
              }}
            >
              <Icon name={isMaximized ? 'winRestore' : 'winMax'} className="nr-icon is-xs" />
            </button>
            <button
              type="button"
              className="nr-win-btn is-close"
              aria-label="关闭窗口"
              title="关闭"
              onClick={() => {
                try {
                  void getCurrentWindow().close();
                } catch {}
              }}
            >
              <Icon name="winClose" className="nr-icon is-xs" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
});
