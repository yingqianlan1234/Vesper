(native, metadata) => {
  const call = (op, ...args) => {
    const { Ok, Err } = JSON.parse(native(op, JSON.stringify(args)))
    if (Err) throw Error(Err)
    return Ok
  }
  const log = (...values) => call('log', values.map(String).join(' ').slice(0, 512))
  globalThis.console = { log, info: log, warn: log, error: log, debug: log, group: log, groupEnd() {} }
  const timers = new Map()
  let sequence = 0
  globalThis.setTimeout = (fn, ms, ...args) => {
    const id = ++sequence
    timers.set(id, { at: Date.now() + (+ms || 0), run: () => fn(...args) })
    return id
  }
  globalThis.clearTimeout = id => timers.delete(id)
  const requests = new Map()
  const request = (url, options, callback) => {
    const id = ++sequence
    requests.set(id, callback)
    Promise.resolve().then(() => {
      if (!requests.has(id)) return
      try { call('request', id, url, options) }
      catch (error) { requests.delete(id); callback(error) }
    })
    return () => { if (requests.delete(id)) call('cancel', id) }
  }
  const from = (data, encoding) => new Uint8Array(typeof data === 'string' ? call('from', data, encoding) : data)
  const bytes = data => Array.from(from(data))
  const bufToString = (buf, encoding) => call('string', bytes(buf), encoding)
  const binary = (op, ...args) => from(call(op, ...args))
  const info = JSON.parse(metadata)
  let sources, handler, plugin
  globalThis.lx = {
    version: '2.0.0', env: 'desktop', currentScriptInfo: info,
    EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
    on(event, fn) { if (event === 'request') handler = fn },
    async send(event, data) {
      if (event === 'inited') sources = data.sources
      if (event === 'updateAlert') log('更新提示', data.log)
    },
    request,
    utils: {
      buffer: { from, bufToString },
      crypto: {
        md5: text => call('md5', text),
        randomBytes: length => binary('randomBytes', length),
        aesEncrypt: (data, mode, key, iv) => binary('aes', bytes(data), mode, bytes(key), bytes(iv)),
        rsaEncrypt: (data, key) => binary('rsa', bytes(data), typeof key === 'string' ? key : bufToString(key))
      },
      zlib: {
        async inflate(data) { return binary('inflate', bytes(data)) },
        async deflate(data) { return binary('deflate', bytes(data)) }
      }
    }
  }
  globalThis.vesper = {
    log, register(value) { plugin = value },
    ...(info.type === 'musicfree' ? { codec: call } : {}),
    request(url, options) {
      return new Promise((resolve, reject) => request(url, options, (err, resp) => err ? reject(err) : resolve(resp)))
    }
  }
  let result, waiting
  return (method, input) => {
    if (method === 'reply') {
      const [id, { Ok: response, Err: error }] = JSON.parse(input)
      const callback = requests.get(id)
      if (!callback) return
      requests.delete(id)
      if (error) return callback(Error(error))
      if (info.type === 'musicfree') response.rawBody = response.body
      try { response.body = JSON.parse(response.body) } catch {}
      callback(null, response, response.body)
      return
    }
    if (method === 'poll') {
      if (waiting && sources && typeof handler === 'function') {
        const resume = waiting
        waiting = null
        resume()
        return result || 'again'
      }
      if (result) return result
      for (const [id, entry] of timers) {
        if (entry.at <= Date.now()) { timers.delete(id); entry.run(); return 'again' }
      }
      return timers.size || requests.size ? 'timer' : ''
    }
    const args = JSON.parse(input)
    const run = () => {
      if (method === 'lx') {
        if (!sources || typeof handler !== 'function') throw Error('LX 握手不完整')
        return sources
      }
      if (method === 'musicUrl') return handler(args)
      if (!['search','playlist','lyrics','playback-url'].every(k => typeof plugin?.[k] === 'function'))
        throw Error('缺少音源接口')
      if (method === 'musicfree') return plugin.metadata
      return method === 'source' ? true : plugin[method](args)
    }
    const fail = e => { result = JSON.stringify({ error: String(e) + '\n' + (e?.stack || '') }) }
    const start = () => {
      try {
        const response = run()
        if (method === 'lx' || method === 'source') result = JSON.stringify({ value: response })
        else Promise.resolve(response).then(value => { result = JSON.stringify({ value }) }).catch(fail)
      } catch (e) { fail(e) }
    }
    if ((method === 'lx' || method === 'musicUrl') && (!sources || typeof handler !== 'function')) waiting = start
    else start()
  }
}
