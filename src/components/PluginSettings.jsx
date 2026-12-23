import React, { useRef, useState } from 'react';
import { activate, download, fetchRegistry, inspect, registryUrl } from '../source-plugins.js';
import { compareSemver } from '../updater.js';

const registryKey = 'vesper.pluginRegistry';
const kind = p => p.type === 'musicfree' ? 'MusicFree 音源' : p.type === 'source' ? '全功能音源' : 'LX 解析';

function sourceLabel(url) {
  try { return new URL(url).host || '未知来源'; }
  catch { return '来源地址无效'; }
}

export function PluginSettings({ items, onChange }) {
  const file = useRef(null);
  const dialog = useRef(null);
  const [url, setUrl] = useState(() => globalThis.localStorage?.getItem(registryKey) || registryUrl);
  const [market, setMarket] = useState(null);
  const [pending, setPending] = useState(null);
  const [notice, setNotice] = useState(null);
  const busy = notice?.state === 'busy';

  async function perform(place, label, task) {
    setNotice({ place, state: 'busy', text: label + '…' });
    try {
      const text = await task();
      setNotice(text ? { place, state: 'done', text } : null);
    } catch (e) {
      setNotice({ place, state: 'error', text: label + '失败：' + (e?.message || String(e)) });
    }
  }

  function feedback(place) {
    if (notice?.place !== place) return null;
    return <p className="plugin-feedback" role={notice.state === 'error' ? 'alert' : 'status'}>{notice.text}</p>;
  }

  function ask(plugin, action, place, source) {
    setPending({ plugin, action, place, source });
    dialog.current.showModal();
  }

  function apply() {
    dialog.current.close();
    const { action, plugin, place } = pending;
    setPending(null);
    const name = plugin.metadata.name;
    perform(place, action + '「' + name + '」', async () => {
      const next = items.filter(p => p.metadata.id !== plugin.metadata.id);
      if (action !== '删除') next.push(await activate(plugin));
      onChange(next);
      return name + ' 已' + action;
    });
  }

  function toggle(plugin) {
    const action = plugin.enabled ? '停用' : '启用';
    perform('manage', action + '「' + plugin.metadata.name + '」', async () => {
      const replacement = plugin.enabled ? {...plugin, enabled:false} : await activate(plugin);
      onChange(items.map(p => p === plugin ? replacement : p));
      return plugin.metadata.name + ' 已' + action;
    });
  }

  function loadMarket(e) {
    e.preventDefault();
    setMarket(null);
    perform('list', '加载清单', async () => {
      const list = await fetchRegistry(url);
      localStorage.setItem(registryKey, url);
      setMarket(list);
    });
  }

  const candidate = pending?.plugin;
  const previous = candidate && items.find(p => p.metadata.id === candidate.metadata.id);
  const loading = busy && notice.place === 'list';
  const failed = notice?.place === 'list' && notice.state === 'error';
  return <div className="nr-settings-panel plugin-settings" role="region" aria-label="插件">
    <header className="nr-settings-head plugin-line">
      <h2>插件</h2>
      <button type="button" className="nr-soft-btn" disabled={busy} onClick={() => file.current.click()}>导入本地脚本</button>
      <input hidden type="file" ref={file} accept=".js" onChange={e => {
        const selected = e.target.files[0];
        e.target.value = '';
        if (selected) perform('local', '检查本地脚本', async () => {
          if (selected.size > 1048576) throw Error('脚本超过 1 MiB');
          ask(await inspect(await selected.arrayBuffer()), '安装', 'local');
        });
      }} />
    </header>
    {feedback('local')}
    <section className="nr-settings-card">
      <div className="nr-settings-card-head plugin-line">
        <h3>插件市场{market && ' · ' + market.length}</h3>
        <button className="nr-soft-btn" onClick={() => document.getElementById('plugin-installed').focus()}>管理已安装 · {items.length}</button>
      </div>
      <form className="plugin-line" onSubmit={loadMarket}>
        <input type="url" aria-label="市场清单地址" value={url} required disabled={busy}
          onChange={e => { setUrl(e.target.value); setMarket(null); setNotice(null); }} />
        <button className="nr-primary-btn" disabled={busy}>
          {loading ? '加载中…' : failed ? '重试' : market ? '刷新清单' : '加载清单'}
        </button>
      </form>
      {feedback('list')}
      {market?.length === 0 && <p className="plugin-feedback" role="status">这份清单暂无插件。可更换清单地址或导入本地脚本。</p>}
      {market?.map(p => {
        const local = items.find(item => item.metadata.id === p.id);
        const update = local && compareSemver(p.version, local.metadata.version) > 0;
        const action = update ? '更新' : '安装';
        const place = 'market:' + p.id;
        const source = sourceLabel(p.url);
        return <article key={p.id} className="plugin-entry">
          <div className="plugin-line">
            <div>
              <strong>{p.name}</strong> <span className="plugin-version">{p.version}</span>
              <p>{p.description}</p>
              <p className="plugin-meta">{kind(p)} · {typeof p.author === 'string' && p.author.trim() ? p.author : '作者未注明'} · {source}
                {Number.isSafeInteger(p.size) && p.size > 0 && ' · ' + Math.ceil(p.size / 1024) + ' KiB'}</p>
            </div>
            <aside>
              <span className="plugin-meta">{update ? '可更新 · 本地 ' + local.metadata.version : local ? '已安装 · ' + local.metadata.version : '未安装'}</span>
              {(!local || update) && <button className="nr-primary-btn" disabled={busy}
                onClick={() => perform(place, '下载并校验「' + p.name + '」', async () => {
                  ask(await inspect(await download(p.url), p), action, place, source);
                })}>{action}</button>}
            </aside>
          </div>
          {feedback(place)}
        </article>;
      })}
    </section>
    <section className="nr-settings-card">
      <div className="nr-settings-card-head"><h3 id="plugin-installed" tabIndex={-1}>已安装 · {items.length}</h3></div>
      {feedback('manage')}
      {!items.length && <p>还没有插件。全功能音源会出现在顶部平台菜单，LX 脚本在内置源取链失败时补充链接。</p>}
      {items.map(p => <div className="plugin-line plugin-entry" key={p.metadata.id}>
        <div><strong>{p.metadata.name}</strong> <span className="plugin-version">{p.metadata.version}</span>
          <p className="plugin-meta">{kind(p.metadata)} · {p.enabled ? '已启用' : '已停用'} {Object.keys(p.sources || {}).join(' / ')}</p>
        </div>
        <aside>
          <button className="nr-soft-btn" disabled={busy} onClick={() => toggle(p)}>{p.enabled ? '停用' : '启用'}</button>
          <button className="nr-soft-btn" disabled={busy} onClick={() => ask(p, '删除', 'manage')}>删除</button>
        </aside>
      </div>)}
    </section>
    <dialog ref={dialog} aria-labelledby="plugin-confirm" onCancel={() => setPending(null)}>
      {candidate && <>
        <h3 id="plugin-confirm">{pending.action}「{candidate.metadata.name}」？</h3>
        <p>{kind(candidate.metadata)} · {candidate.metadata.version} · {candidate.metadata.author || '作者未注明'}</p>
        {pending.action !== '删除' && <>
          <p>{candidate.metadata.description}</p>
          {previous && <p>将替换已安装的「{previous.metadata.name}」{previous.metadata.version}。</p>}
          <p>脚本可访问公网，并接收搜索词或歌曲信息。请确认来源可信。</p>
          <p>{pending.source ? pending.source + ' · SHA-256 与清单一致' : '本地脚本 · 请与发布者提供的 SHA-256 核对'}</p>
          <code>{candidate.sha256}</code>
        </>}
        <div className="plugin-line">
          <button className="nr-soft-btn" onClick={() => {dialog.current.close(); setPending(null);}}>取消</button>
          <button className="nr-primary-btn" onClick={apply}>确认{pending.action}</button>
        </div>
      </>}
    </dialog>
  </div>;
}
