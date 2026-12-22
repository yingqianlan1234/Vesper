import React, { useRef, useState } from 'react';
import { activate, download, fetchRegistry, inspect, registryUrl } from '../source-plugins.js';

const registryKey = 'vesper.pluginRegistry';
const kind = p => p.type === 'source' ? '全功能音源' : 'LX 解析';

export function PluginSettings({ items, onChange }) {
  const file = useRef(null);
  const dialog = useRef(null);
  const [url, setUrl] = useState(() => globalThis.localStorage?.getItem(registryKey) || registryUrl);
  const [market, setMarket] = useState(null);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function perform(task) {
    setBusy(true);
    setMessage('');
    try { await task(); }
    catch (e) { setMessage(String(e?.message || e)); }
    finally { setBusy(false); }
  }

  function ask(plugin, action) {
    setPending({ plugin, action });
    dialog.current.showModal();
  }

  function apply() {
    dialog.current.close();
    const { action, plugin } = pending;
    setPending(null);
    perform(async () => {
      const next = items.filter(p => p.metadata.id !== plugin.metadata.id);
      if (action === '安装') next.push(await activate(plugin));
      onChange(next);
      setMessage(plugin.metadata.name + ' 已' + action);
    });
  }

  function toggle(plugin) {
    perform(async () => {
      const replacement = plugin.enabled ? {...plugin, enabled:false} : await activate(plugin);
      onChange(items.map(p => p === plugin ? replacement : p));
    });
  }

  const candidate = pending?.plugin;
  return <div className="nr-settings-panel plugin-settings" role="region" aria-label="插件">
    <header className="nr-settings-head plugin-line">
      <h2>插件</h2>
      <button type="button" className="nr-soft-btn" disabled={busy} onClick={() => file.current.click()}>导入本地脚本</button>
      <input hidden type="file" ref={file} accept=".js" onChange={e => {
        const selected = e.target.files[0];
        e.target.value = '';
        if (selected) perform(async () => {
          if (selected.size > 1048576) throw Error('脚本超过 1 MiB');
          ask(await inspect(await selected.arrayBuffer()), '安装');
        });
      }} />
    </header>
    {(busy || message) && <div role="status">{busy ? '处理中…' : message}</div>}
    <section className="nr-settings-card">
      <div className="nr-settings-card-head"><h3>已安装 · {items.length}</h3></div>
      {!items.length && <p>还没有插件。全功能音源会出现在顶部平台菜单，LX 脚本在内置源取链失败时补充链接。</p>}
      {items.map(p => <div className="plugin-line" key={p.metadata.id}>
        <div><strong>{p.metadata.name}</strong> · {p.metadata.version}
          <p>{kind(p.metadata)} · {p.enabled ? '已启用' : '已停用'} {Object.keys(p.sources || {}).join(' / ')}</p>
        </div>
        <button className="nr-soft-btn" disabled={busy} onClick={() => toggle(p)}>{p.enabled ? '停用' : '启用'}</button>
        <button className="nr-soft-btn" disabled={busy} onClick={() => ask(p, '删除')}>删除</button>
      </div>)}
    </section>
    <section className="nr-settings-card">
      <div className="nr-settings-card-head"><h3>插件市场</h3></div>
      <form className="plugin-line" onSubmit={e => {
        e.preventDefault();
        perform(async () => {
          setMarket(null);
          const list = await fetchRegistry(url);
          localStorage.setItem(registryKey, url);
          setMarket(list);
        });
      }}>
        <input type="url" aria-label="市场清单地址" value={url} required disabled={busy}
          onChange={e => { setUrl(e.target.value); setMarket(null); }} />
        <button className="nr-soft-btn" disabled={busy}>加载清单</button>
      </form>
      {market?.length === 0 && <p>这份清单暂无插件。</p>}
      {market?.map(p => <div key={p.id} className="plugin-line">
        <div><strong>{p.name}</strong> · {p.version} · {kind(p)}<p>{p.description}</p></div>
        <button className="nr-soft-btn" disabled={busy} onClick={() => perform(async () =>
          ask(await inspect(await download(p.url), p), '安装'))}>安装</button>
      </div>)}
    </section>
    <dialog ref={dialog} aria-labelledby="plugin-confirm" onCancel={() => setPending(null)}>
      {candidate && <>
        <h3 id="plugin-confirm">{pending.action}「{candidate.metadata.name}」？</h3>
        <p>{kind(candidate.metadata)} · {candidate.metadata.version} · {candidate.metadata.author}</p>
        {pending.action === '安装' && <>
          <p>{candidate.metadata.description}</p>
          <p>脚本可访问公网，并接收搜索词或歌曲信息。请确认来源可信。</p>
          {items.some(p => p.metadata.id === candidate.metadata.id) && <p>将替换同 ID 的已装插件。</p>}
          <p>SHA-256</p><code>{candidate.sha256}</code>
        </>}
        <div className="plugin-line">
          <button className="nr-soft-btn" onClick={() => {dialog.current.close(); setPending(null);}}>取消</button>
          <button className="nr-soft-btn" onClick={apply}>确认{pending.action}</button>
        </div>
      </>}
    </dialog>
  </div>;
}
