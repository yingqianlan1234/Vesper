import { enabledSources, providerId } from './source-plugins.js';

export function aggregateSources(plugins, capabilities) {
  return [
    { id: 'netease', name: '网易云音乐' },
    { id: 'qqmusic', name: 'QQ 音乐' },
    ...enabledSources(plugins).map(p => ({ id: providerId(p), name: p.metadata.name })),
  ].filter(({ id }) => capabilities[id]?.search && capabilities[id].available !== false);
}

export function searchGroups(groups, query, getProvider, workRef, publish, timeout = 20000) {
  return Promise.all(groups.map(async ({ id }) => {
    const accountId = workRef.current[id].profile?.userId || null;
    let timer;
    try {
      const request = async () => {
        const provider = await getProvider(id);
        return provider.search(query, id === 'qqmusic' ? { page: 1, pageSize: 5 } : undefined);
      };
      const { result } = await Promise.race([
        request(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('搜索超时')), timeout);
        }),
      ]);
      const tracks = result?.songs ?? (result?.songCount === 0 ? [] : null);
      if (!Array.isArray(tracks) || tracks.some(t => t?.id == null || typeof t.name !== 'string'))
        throw Error('搜索结果数据不完整');
      const workspace = workRef.current[id];
      if (workspace.identityUnknown || (workspace.profile?.userId || null) !== accountId)
        throw Error('账号状态已变化，请确认账号后重试');
      publish(id, { tracks: tracks.map(t => ({ ...t, provider: id, accountId })) });
    } catch (error) {
      publish(id, { error: error?.message || String(error || '搜索失败') });
    } finally {
      clearTimeout(timer);
    }
  }));
}
