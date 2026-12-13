import React, { useRef } from 'react';

const CHANNELS = [
  {
    id: 'stable',
    title: '正式版',
    code: 'Release',
    description: '稳定且经过测试的新功能与修复，更新频率较慢。',
    versionPrefix: '最新正式版',
  },
  {
    id: 'beta',
    title: '预览版',
    code: 'Beta',
    description: '抢先体验最新界面与功能，稳定性较低，更新频率更快。',
    versionPrefix: '最新预览版',
  },
];

function isPrerelease(version) {
  if (typeof version !== 'string') return false;
  const cleaned = version.trim().replace(/^[vV]/, '');
  if (!cleaned) return false;
  return cleaned.split('+', 1)[0].includes('-');
}

function formatVersionReadout(id, versions) {
  const value = id === 'beta'
    ? (versions?.betaVersion || versions?.stableVersion || null)
    : (versions?.stableVersion || null);
  if (value) {
    return { text: `v${String(value).replace(/^[vV]/, '')}`, state: 'ready' };
  }
  if (versions?.loading) {
    return { text: '获取中…', state: 'loading' };
  }
  const hasError = id === 'beta' ? (versions?.betaError && versions?.stableError) : versions?.stableError;
  return { text: hasError ? '暂未获取' : '—', state: 'empty' };
}

export function UpdateChannelCard({
  channel = 'stable',
  currentVersion = '1.6.1',
  channelVersions = null,
  disabled = false,
  busy = false,
  onSelectChannel,
  onRefreshVersions,
}) {
  const activeChannel = channel === 'beta' ? 'beta' : 'stable';
  const radioRefs = useRef({});
  const showReturnHint = activeChannel === 'stable' && isPrerelease(currentVersion);
  const loading = Boolean(channelVersions?.loading);

  const handleSelect = nextId => {
    if (disabled || busy || nextId === activeChannel) return;
    onSelectChannel?.(nextId);
  };

  const handleKeyDown = (e, index) => {
    if (disabled || busy) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = CHANNELS[(index + 1) % CHANNELS.length];
      radioRefs.current[next.id]?.focus();
      onSelectChannel?.(next.id);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = CHANNELS[(index - 1 + CHANNELS.length) % CHANNELS.length];
      radioRefs.current[prev.id]?.focus();
      onSelectChannel?.(prev.id);
    }
  };

  return (
    <section className="nr-uca-section" aria-label="更新通道设置">
      <div className="nr-uca-head">
        <div className="nr-uca-head-copy">
          <h3 className="nr-uca-title">更新通道</h3>
          <p className="nr-uca-lead">选择 Vesper 接收的版本轨道，安装包均经本地公钥签名校验。</p>
        </div>
        {typeof onRefreshVersions === 'function' && (
          <button
            type="button"
            className="nr-uca-refresh"
            disabled={disabled || loading}
            onClick={() => onRefreshVersions({ force: true })}
          >
            <svg
              className={'nr-uca-refresh-icon' + (loading ? ' is-spin' : '')}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M20.5 4v6h-6M20 9a8.4 8.4 0 1 0 .1 5" />
            </svg>
            <span>{loading ? '查询中' : '刷新版本'}</span>
          </button>
        )}
      </div>

      <div
        className="nr-uca-list"
        role="radiogroup"
        aria-label="更新通道"
        aria-disabled={disabled || busy}
      >
        {CHANNELS.map((item, index) => {
          const selected = activeChannel === item.id;
          const readout = formatVersionReadout(item.id, channelVersions);
          const isBeta = item.id === 'beta';
          return (
            <button
              key={item.id}
              ref={el => {
                radioRefs.current[item.id] = el;
              }}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={disabled || busy}
              className={
                'nr-uca-card' +
                (selected ? ' is-selected' : '') +
                (isBeta ? ' is-beta' : ' is-stable')
              }
              onClick={() => handleSelect(item.id)}
              onKeyDown={e => handleKeyDown(e, index)}
            >
              <span className="nr-uca-rail" aria-hidden="true" />
              <div className="nr-uca-main">
                <div className="nr-uca-heading">
                  <span className="nr-uca-radio-dot" aria-hidden="true">
                    <span className="nr-uca-radio-core" />
                  </span>
                  <strong className="nr-uca-name">{item.title}</strong>
                  <span className="nr-uca-code">{item.code}</span>
                  {selected && (
                    <span className="nr-uca-active-badge">
                      {busy ? '切换中…' : '当前通道'}
                    </span>
                  )}
                </div>
                <p className="nr-uca-desc">{item.description}</p>
              </div>

              <div className="nr-uca-ver-col">
                <span className="nr-uca-ver-label">{item.versionPrefix}</span>
                <span className={`nr-uca-ver-value is-${readout.state}`}>
                  {readout.text}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {showReturnHint && (
        <p className="nr-uca-note" role="status">
          <span className="nr-uca-note-dot" aria-hidden="true" />
          <span>
            当前正在运行预览版（v{String(currentVersion).replace(/^[vV]/, '')}），切回正式版后不会强制降级，将在下一个更高正式版发布时自动回归正式通道。
          </span>
        </p>
      )}
    </section>
  );
}

export default UpdateChannelCard;
