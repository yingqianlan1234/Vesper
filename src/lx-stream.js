import { invoke } from '@tauri-apps/api/core';

const interrupted = () => Object.assign(Error('播放已取消'), { name: 'AbortError' });
const release = handle => void invoke('lx_stream', { handle }).catch(() => {});

// One session per foreground resolution. Only the selected session ever opens a socket.
export function streamSession(valid) {
  const controller = new AbortController();
  const { signal } = controller;
  const end = performance.now() + 60000;
  let handle, downloadKey, target, attach, committed = false;
  const remaining = () => end - performance.now();
  const check = () => {
    if (signal.aborted || !valid()) throw interrupted();
    if (remaining() <= 0) throw Error('补链超时');
  };
  function close() {
    if (handle) release(handle);
    if (downloadKey) release(downloadKey);
    downloadKey = null;
    handle = null;
  }
  function cancel() {
    controller.abort();
    close();
  }
  function bounded(start, limit) {
    let timer, abort;
    return new Promise((resolve, reject) => {
      check();
      abort = () => reject(interrupted());
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => reject(Error('补链超时')), Math.min(limit, remaining()));
      Promise.resolve(start()).then(resolve, reject);
    }).finally(() => {
      clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
    });
  }
  async function play(source, limit) {
    let playing, failed, attached = false;
    try {
      await bounded(() => new Promise((resolve, reject) => {
        playing = () => {
          try { check(); committed = true; resolve(); } catch (error) { reject(error); }
        };
        failed = () => reject(Error('音频解码失败'));
        if (source instanceof Blob && source.type && target.canPlayType?.(source.type) === '') {
          reject(Error('格式不支持'));
          return;
        }
        target.addEventListener('playing', playing);
        target.addEventListener('error', failed);
        attached = true;
        attach(target, source);
        Promise.resolve(target.play()).catch(reject);
      }), limit);
    } finally {
      if (playing) target.removeEventListener('playing', playing);
      if (failed) target.removeEventListener('error', failed);
      if (attached && !committed && valid()) {
        target.pause?.();
        target.removeAttribute?.('src');
        target.load?.();
      }
    }
  }
  return {
    cancel, signal,
    get committed() { return committed; },
    get streaming() { return !!handle; },
    mount(element, setSource) { target = element; attach = setSource; },
    async attempt(url, audio) {
      check();
      let accepting = true;
      try {
        handle = await bounded(async () => {
          const local = await invoke('lx_stream', { url });
          if (!accepting || signal.aborted || !valid()) {
            release(local);
            throw interrupted();
          }
          if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}$/.test(local)) throw Error('无效媒体句柄');
          return local;
        }, 4000);
        await play(handle, 4000);
      } catch {
        accepting = false;
        close();
        check();
        const key = 'blob:' + crypto.randomUUID();
        downloadKey = key;
        const result = await bounded(async () => {
          try {
            return await audio(url, { key, remaining: Math.max(0, Math.floor(remaining())) });
          } finally {
            if (downloadKey === key) downloadKey = null;
          }
        }, 25000).finally(() => {
          if (downloadKey === key) close();
        });
        await play(result.data[0].url, remaining());
      } finally {
        accepting = false;
      }
    },
  };
}
