(html) => {
  // 仅解析静态片段。保留原文偏移以便 html() 取回内部标记。
  const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'}
  const decode = s => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#x[\da-f]+|#\d+);/gi,
    (_, key) => entities[key] ?? String.fromCodePoint(Number(key.slice(1).replace(/^x/i,'0x'))))
  const root = {children:[],start:0,end:html.length}
  let current = root
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<\/?[\w:-]+(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</g)) {
    const token = m[0]
    if (token.startsWith('<!--')) continue
    const tag = /^<(\/?)([\w:-]+)/.exec(token)
    if (!tag) { current.children.push({text:decode(token)}); continue }
    const name = tag[2].toLowerCase()
    if (tag[1]) {
      let node = current
      while (node.parent && node.name !== name) node = node.parent
      if (node.parent) { node.end = m.index; current = node.parent }
      continue
    }
    const attrs = Object.create(null)
    for (const [,k,a,b,c] of token.slice(tag[0].length,-1).matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?/g))
      attrs[k.toLowerCase()] = decode(a ?? b ?? c ?? '')
    const node = {name,attribs:attrs,parent:current,children:[],start:m.index + token.length,end:html.length}
    current.children.push(node)
    if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(name) || token.endsWith('/>'))
      node.end = node.start
    else current = node
  }
  function matches(node, selector) {
    if (!node.name) return false
    const tag = /^[\w-]+|^\*/.exec(selector)?.[0] || ''
    if (tag && tag !== '*' && node.name !== tag.toLowerCase()) return false
    let rest = selector.slice(tag.length)
    const attrs = node.attribs
    while (rest) {
      const m = /^(?:([.#])([\w-]+)|\[([\w:-]+)(?:=["']?([^"'\]]*)["']?)?\])/.exec(rest)
      if (!m) throw Error('不支持的选择器 ' + selector)
      if (m[1] === '.' ? !attrs.class?.split(/\s+/).includes(m[2])
        : m[1] === '#' ? attrs.id !== m[2]
        : !(m[3] in attrs) || (m[4] !== undefined && attrs[m[3]] !== m[4])) return false
      rest = rest.slice(m[0].length)
    }
    return true
  }
  const descendants = n => n.children.flatMap(c => c.name ? [c,...descendants(c)] : [])
  const text = n => n.text ?? n.children.map(text).join('')
  function wrap(nodes) {
    const result = {
      length:nodes.length, get:i => i == null ? nodes.slice() : nodes.at(i),
      toArray:() => nodes.slice(), eq:i => wrap(nodes.at(i) ? [nodes.at(i)] : []),
      first:() => result.eq(0), last:() => result.eq(-1),
      text:() => nodes.map(text).join(''),
      html:() => nodes.length ? html.slice(nodes[0].start,nodes[0].end) : null,
      attr:k => nodes[0]?.attribs?.[k],
      each(fn) { for (const [i,n] of nodes.entries()) if (fn.call(n,i,n) === false) break; return result },
      map:fn => wrap(nodes.map((n,i) => fn.call(n,i,n)).flat().filter(v => v != null)),
      parent:() => wrap([...new Set(nodes.map(n => n.parent).filter(Boolean))]),
      children:s => wrap(nodes.flatMap(n => n.children.filter(c => c.name && (!s || matches(c,s))))),
      find(selector) {
        const all = selector.split(',').flatMap(group => {
          let found = nodes, direct = false
          for (const part of group.trim().replace(/>/g,' > ').split(/\s+/)) {
            if (part === '>') { direct = true; continue }
            found = [...new Set(found.flatMap(n => direct ? n.children : descendants(n)).filter(n => matches(n,part)))]
            direct = false
          }
          return found
        })
        return wrap([...new Set(all)])
      }
    }
    return Object.assign(result,nodes)
  }
  return selector => typeof selector === 'string' ? wrap([root]).find(selector) : wrap(selector ? [selector] : [])
}
