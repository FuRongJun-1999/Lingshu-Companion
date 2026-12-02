// static-server.js · 桌宠静态服务
//
// 功能名：把渲染页面与 Live2D 资源放在同一个源下
// 生效条件：Node ≥18（只用内置模块）
// 子功能：
//   - 按挂载点把不同根目录映射到不同 URL 前缀（/pet → 桌宠目录，/ → 资源目录）
//   - 页面与纹理同源，才能开 webSecurity（否则跨源纹理进不了 WebGL）
//   - 拒绝路径穿越、不列目录、带 nosniff
// 执行：由 main.js 调用 createStaticServer(...).start()
// 验证方式：node body/test/server.test.cjs；启动后 GET /pet/renderer/model.html 返回 200
// 不适用条件：仅监听回环；未做鉴权（本地开发用）

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.moc3': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
}

/** URL 路径 → 安全的绝对文件路径；越界返回 null。 */
function resolveSafe(root, urlPath) {
  if (!root) return null
  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch (e) {
    return null
  }
  if (decoded.indexOf(String.fromCharCode(0)) !== -1) return null
  // 归一化后再判前缀，防止 /pet/../../etc 这类穿越
  const abs = path.resolve(root, '.' + path.posix.normalize('/' + decoded))
  const rootAbs = path.resolve(root)
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) return null
  return abs
}

/**
 * @param {{mounts: Array<{prefix: string, root: string}>, port?: number, host?: string,
 *          ports?: number[], log?: Function}} opts
 *   mounts 按 prefix 长度从长到短匹配，/ 作为兜底。
 */
function createStaticServer(opts) {
  opts = opts || {}
  const host = opts.host || '127.0.0.1'
  const log = opts.log || function () {}
  const mounts = (opts.mounts || []).slice()
    .filter((m) => m && m.prefix && m.root)
    .sort((a, b) => b.prefix.length - a.prefix.length)

  function pickMount(pathname) {
    for (const m of mounts) {
      if (m.prefix === '/') return { mount: m, rest: pathname }
      if (pathname === m.prefix || pathname.startsWith(m.prefix + '/')) {
        return { mount: m, rest: pathname.slice(m.prefix.length) || '/' }
      }
    }
    return null
  }

  function handle(req, res) {
    const method = req.method || 'GET'
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('method not allowed')
    }

    let pathname
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    } catch (e) {
      res.writeHead(400)
      return res.end('bad request')
    }

    const hit = pickMount(pathname)
    if (!hit) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('not found')
    }

    const abs = resolveSafe(hit.mount.root, hit.rest)
    if (!abs) {
      log('[static] 拒绝越界:', pathname)
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('forbidden')
    }

    fs.stat(abs, (err, st) => {
      if (err || !st.isFile()) {
        if (!err && st.isDirectory()) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
          return res.end('directory listing disabled')
        }
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        return res.end('not found')
      }
      const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream'
      res.writeHead(200, {
        'content-type': type,
        'content-length': String(st.size),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      })
      if (method === 'HEAD') return res.end()
      const stream = fs.createReadStream(abs)
      stream.on('error', () => { try { res.destroy() } catch (e) {} })
      stream.pipe(res)
    })
  }

  let server = null
  let boundPort = 0

  function listenOn(port) {
    return new Promise((resolve, reject) => {
      const s = http.createServer(handle)
      s.once('error', (e) => { try { s.close() } catch (e2) {}; reject(e) })
      s.listen(port, host, () => { resolve(s) })
    })
  }

  return {
    /** 依次尝试 ports，第一个能绑上的就用；全失败则抛错，由 Electron 调用方安全退出。 */
    async start(ports) {
      const want = (ports && ports.length ? ports : (opts.ports || [opts.port || 8770]))
        .filter((p) => Number.isFinite(p))
      const tried = []
      for (const p of want) {
        try {
          server = await listenOn(p)
          boundPort = (server.address() || {}).port || p
          log('[static] 监听 ' + host + ':' + boundPort)
          return { port: boundPort, base: 'http://' + host + ':' + boundPort }
        } catch (e) {
          tried.push(p + ':' + (e && e.code))
        }
      }
      throw new Error('静态服务起不来，试过 ' + tried.join(', '))
    },
    base() { return boundPort ? 'http://' + host + ':' + boundPort : '' },
    port() { return boundPort },
    async close() {
      if (!server) return
      await new Promise((r) => server.close(() => r()))
      server = null
      boundPort = 0
    },
    _handle: handle,
  }
}

module.exports = { createStaticServer, resolveSafe, MIME }
