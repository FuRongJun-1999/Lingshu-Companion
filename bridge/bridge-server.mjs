import http from 'node:http'
import { URL, pathToFileURL } from 'node:url'

const BODY_LIMIT = 64 * 1024
const QUEUE_LIMIT = 512
const MUTATING = new Set(['/set', '/pose', '/motion', '/mouth', '/mouth-batch'])
const MOUTH_POINTS_LIMIT = 3000
const MOUTH_POINT_HORIZON_MS = 600000

function json(res, status, value) {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' })
  res.end(body)
}

function localHostMatches(header, port) {
  if (!header) return false
  try {
    const u = new URL('http://' + header)
    return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && Number(u.port) === Number(port) && !u.username && !u.password
  } catch { return false }
}

function isDesktopUiOrigin(origin) {
  return ['8770', '8776', '8777', '8778'].some((port) => origin === 'http://127.0.0.1:' + port)
}

function createBridgeServer(options = {}) {
  const host = options.host || '127.0.0.1'
  const commands = []
  const mouthClients = new Set()
  let seq = 0
  let boundPort = options.port ?? 8789
  let server
  let heartbeat = null

  function enqueue(command) {
    const item = { ...command, seq: ++seq }
    commands.push(item)
    if (commands.length > QUEUE_LIMIT) commands.splice(0, commands.length - QUEUE_LIMIT)
    return item
  }

  async function readJson(req) {
    let size = 0
    const chunks = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > BODY_LIMIT) throw Object.assign(new Error('body too large'), { status: 413 })
      chunks.push(chunk)
    }
    if (!size) throw Object.assign(new Error('JSON body required'), { status: 400 })
    let value
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }) }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('JSON object required'), { status: 400 })
    return value
  }

  function handle(req, res) {
    const port = server?.address()?.port || boundPort
    if (!localHostMatches(req.headers.host, port)) return json(res, 403, { ok: false, error: 'invalid Host' })
    if (req.method === 'OPTIONS') return json(res, 405, { ok: false, error: 'preflight not supported' })

    let url
    try { url = new URL(req.url || '/', 'http://127.0.0.1') }
    catch { return json(res, 400, { ok: false, error: 'invalid URL' }) }

    const readOnly = req.method === 'GET' && (url.pathname === '/cmd' || url.pathname === '/cmds' || url.pathname === '/mouth-stream')
    const origin = req.headers.origin
    if (origin && (!readOnly || !isDesktopUiOrigin(origin))) return json(res, 403, { ok: false, error: 'Origin not allowed' })
    if (origin && readOnly) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('vary', 'Origin')
    }

    if (url.pathname === '/cmds' && req.method === 'GET') {
      const raw = Number(url.searchParams.get('since') || 0)
      if (!Number.isSafeInteger(raw) || raw < 0) return json(res, 400, { ok: false, error: 'invalid since' })
      const oldest = commands[0]?.seq ?? (seq + 1)
      const gap = raw < oldest - 1
      return json(res, 200, { commands: commands.filter((c) => c.seq > raw), latest: seq, oldest, gap })
    }
    if (url.pathname === '/cmd' && req.method === 'GET') {
      return json(res, 200, commands.at(-1) || { seq: 0 })
    }
    if (url.pathname === '/mouth-stream' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
      res.write(': connected\n\n')
      mouthClients.add(res)
      res.on('close', () => mouthClients.delete(res))
      if (!heartbeat) heartbeat = setInterval(() => {
        for (const client of mouthClients) {
          try { client.write(': keep-alive\n\n') }
          catch { mouthClients.delete(client) }
        }
      }, 15000)
      return
    }
    if (!MUTATING.has(url.pathname)) return json(res, 404, { ok: false, error: 'not found' })
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      return json(res, 405, { ok: false, error: 'POST required' })
    }
    if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      return json(res, 415, { ok: false, error: 'application/json required' })
    }
    readJson(req).then((body) => {
      if (url.pathname === '/set') {
        if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 120) return json(res, 400, { ok: false, error: 'invalid name' })
        return json(res, 200, { ok: true, command: enqueue({ kind: 'expression', name: body.name.trim() }) })
      }
      if (url.pathname === '/motion') {
        const group = typeof body.group === 'string' ? body.group.trim() : ''
        const index = Number(body.index)
        if (!group || group.length > 80 || !Number.isInteger(index) || index < 0 || index > 10000) return json(res, 400, { ok: false, error: 'invalid motion' })
        return json(res, 200, { ok: true, command: enqueue({ kind: 'motion', group, index }) })
      }
      if (url.pathname === '/pose') {
        const params = body.params
        const ms = Number(body.ms == null ? 2600 : body.ms)
        if (!params || typeof params !== 'object' || Array.isArray(params) || !Number.isFinite(ms) || ms < 0 || ms > 60000) return json(res, 400, { ok: false, error: 'invalid pose' })
        const clean = {}
        for (const [key, value] of Object.entries(params)) {
          const n = Number(value)
          if (!/^[A-Za-z0-9_-]{1,80}$/.test(key) || !Number.isFinite(n) || Math.abs(n) > 100) return json(res, 400, { ok: false, error: 'invalid pose parameter' })
          clean[key] = n
        }
        return json(res, 200, { ok: true, command: enqueue({ kind: 'pose', params: clean, ms: Math.floor(ms) }) })
      }
      if (url.pathname === '/mouth-batch') {
        const points = body.points
        if (!Array.isArray(points) || points.length === 0 || points.length > MOUTH_POINTS_LIMIT) {
          return json(res, 400, { ok: false, error: 'invalid mouth points' })
        }
        const clean = []
        let lastT = -1
        for (const point of points) {
          if (!Array.isArray(point) || point.length !== 2) return json(res, 400, { ok: false, error: 'invalid mouth point' })
          const t = Number(point[0])
          const v = Number(point[1])
          if (!Number.isFinite(t) || t < 0 || t > MOUTH_POINT_HORIZON_MS || t < lastT) return json(res, 400, { ok: false, error: 'invalid mouth time' })
          if (!Number.isFinite(v) || v < 0 || v > 100) return json(res, 400, { ok: false, error: 'invalid mouth value' })
          lastT = t
          clean.push([Math.round(t), Math.round(v)])
        }
        const frame = 'data: ' + JSON.stringify({ plan: clean }) + '\n\n'
        for (const client of mouthClients) {
          try { client.write(frame) } catch { mouthClients.delete(client) }
        }
        return json(res, 200, { ok: true, points: clean.length })
      }
      if (url.pathname === '/mouth') {
        const value = Number(body.value)
        if (!Number.isFinite(value) || value < 0 || value > 100) return json(res, 400, { ok: false, error: 'invalid mouth value' })
        const data = String(Math.round(value))
        for (const client of mouthClients) {
          try { client.write('data: ' + data + '\n\n') } catch { mouthClients.delete(client) }
        }
        return json(res, 200, { ok: true })
      }
    }).catch((error) => {
      json(res, error.status || 400, { ok: false, error: error.message || 'invalid request' })
    })
  }

  return {
    async listen() {
      server = http.createServer(handle)
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(boundPort, host, () => { server.off('error', reject); boundPort = server.address().port; resolve() })
      })
      return { host, port: boundPort }
    },
    close() {
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null }
      for (const client of mouthClients) { try { client.end() } catch {} }
      mouthClients.clear()
      if (!server) return Promise.resolve()
      return new Promise((resolve) => server.close(() => resolve()))
    },
    _snapshot() { return { seq, commands: commands.slice(), mouthClients: mouthClients.size } },
  }
}

export { BODY_LIMIT, QUEUE_LIMIT, createBridgeServer }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bridge = createBridgeServer({ port: Number(process.env.COMPANION_BRIDGE_PORT || 8789) })
  bridge.listen().then(({ host, port }) => console.log('[bridge] listening on http://' + host + ':' + port))
    .catch((error) => { console.error('[bridge] startup failed:', error.message); process.exitCode = 1 })
}
