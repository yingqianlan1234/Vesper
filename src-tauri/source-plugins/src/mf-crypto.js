(call) => {
  const enc = {}
  class WordArray {
    constructor(bytes) {
      this.sigBytes = bytes.length
      this.words = []
      bytes.forEach((b, i) => { this.words[i >>> 2] |= b << (24 - i % 4 * 8) })
    }
    toString(format = enc.Hex) { return format.stringify(this) }
  }
  const bytes = value => {
    if (typeof value === 'string') return call('from', value, 'utf8')
    if (!(value instanceof WordArray)) throw Error('需要 WordArray')
    return Array.from({length:value.sigBytes}, (_, i) => value.words[i >>> 2] >>> (24 - i % 4 * 8) & 255)
  }
  for (const name of ['Hex','Utf8','Base64']) {
    const encoding = name.toLowerCase()
    enc[name] = {
      parse: text => new WordArray(call('from', text, encoding)),
      stringify: data => call('string', bytes(data), encoding)
    }
  }
  function cipher(op, data, key, {mode = 'cbc', iv, padding = 'pkcs7'} = {}) {
    if (!(key instanceof WordArray) || !['cbc','ecb'].includes(mode) || padding !== 'pkcs7')
      throw Error('仅支持原始 AES 密钥、CBC/ECB 和 PKCS7')
    const alg = op === 'aes' ? 'aes-' + key.sigBytes * 8 + '-' + mode : mode
    return new WordArray(call(op, bytes(data), alg, bytes(key), mode === 'cbc' ? bytes(iv) : []))
  }
  const AES = {
    encrypt(data, key, cfg) {
      const ciphertext = cipher('aes', data, key, cfg)
      return { ciphertext, toString: () => ciphertext.toString(enc.Base64) }
    },
    decrypt(data, key, cfg) {
      return cipher('decrypt', typeof data === 'string' ? enc.Base64.parse(data) : data.ciphertext, key, cfg)
    }
  }
  // 防止未实现的枚举值变成 undefined 后意外使用默认 CBC/PKCS7。
  const choices = values => new Proxy(values, {
    get(target, name) {
      if (!Object.hasOwn(target, name)) throw Error('不支持的 CryptoJS 选项 ' + String(name))
      return target[name]
    }
  })
  const api = {AES, enc:choices(enc), mode:choices({CBC:'cbc', ECB:'ecb'}), pad:choices({Pkcs7:'pkcs7'})}
  for (const name of ['MD5','SHA1','SHA256']) api[name] = data => new WordArray(call('digest', name, bytes(data)))
  for (const name of ['HmacSHA1','HmacSHA256'])
    api[name] = (data,key) => new WordArray(call('hmac', name, bytes(data), bytes(key)))
  return api
}
