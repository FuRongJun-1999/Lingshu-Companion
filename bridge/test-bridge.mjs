import assert from 'node:assert/strict'
import http from 'node:http'
import { createBridgeServer, QUEUE_LIMIT } from './bridge-server.mjs'

const bridge = createBridgeServer({ port: 0 })
const { host, port } = await bridge.listen()
const base = 'http://' + host + ':' + port
async function get(path, headers = {}) {
  const r = await fetch(base + path, { headers })
  return { status: r.status, headers: r.headers, body: await r.text() }
}
async function post(path, value, headers = {}) {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof value === 'string' ? value : JSON.stringify(value),
  })
  return { status: r.status, body: await r.text() }
}
try {
  assert.equal((await get('/cmd')).status, 200)
  assert.equal(JSON.parse((await get('/cmd')).body).seq, 0)
  assert.equal((await get('/cmds?since=0')).status, 200)
  assert.equal((await post('/set?name=old', {})).status, 400)
  assert.equal((await get('/set?name=img')).status, 405)
  assert.equal((await post('/set', { name: '笑' })).status, 200)
  assert.equal((await post('/motion', { group: 'Gesture', index: 2 })).status, 200)
  assert.equal((await post('/pose', { params: { ParamAngleX: 5 }, ms: 300 })).status, 200)
  const batch = JSON.parse((await get('/cmds?since=0')).body)
  assert.deepEqual(batch.commands.map((c) => c.kind), ['expression', 'motion', 'pose'])
  assert.deepEqual(batch.commands.map((c) => c.seq), [1, 2, 3])
  assert.equal(JSON.parse((await get('/cmd')).body).kind, 'pose')
  assert.equal((await get('/cmds?since=no')).status, 400)
  assert.equal((await post('/pose', { params: { 'bad key': 1 } })).status, 400)
  assert.equal((await post('/pose', { params: { ParamAngleX: 101 } })).status, 400)
  assert.equal((await post('/motion', { group: 'idle', index: -1 })).status, 400)
  assert.equal((await post('/mouth', { value: 101 })).status, 400)
  assert.equal((await post('/mouth', { value: 45 })).status, 200)
  assert.equal((await post('/set', { name: 'x' }, { Origin: 'https://evil.example' })).status, 403)
  assert.equal((await get('/cmd', { Origin: 'https://evil.example' })).status, 403)
  const badHostStatus = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: host, port, path: '/set', method: 'POST', headers: { host: 'evil.example:' + port, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    req.on('error', reject); req.end(JSON.stringify({ name: 'x' }))
  })
  assert.equal(badHostStatus, 403)
  assert.equal((await post('/set', { name: 'x' }, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post('/set', '{')).status, 400)
  assert.equal((await post('/set', 'x'.repeat(65537))).status, 413)
  const uiRead = await get('/cmd', { Origin: 'http://127.0.0.1:8770' })
  assert.equal(uiRead.status, 200)
  assert.equal(uiRead.headers.get('access-control-allow-origin'), 'http://127.0.0.1:8770')
  assert.equal((await get('/cmds?since=0', { Origin: 'null' })).status, 403)

  for (let i = 0; i < QUEUE_LIMIT + 7; i++) assert.equal((await post('/set', { name: 'e' + i })).status, 200)
  const bounded = JSON.parse((await get('/cmds?since=0')).body)
  assert.equal(bounded.commands.length, QUEUE_LIMIT)
  assert.equal(bounded.gap, true)
  assert.equal(bounded.commands[0].seq, 11)

  // Every received mouth event is delivered to all live SSE subscribers.
  const ac = new AbortController()
  const stream = await fetch(base + '/mouth-stream', { signal: ac.signal, headers: { Origin: 'http://127.0.0.1:8770' } })
  assert.equal(stream.status, 200)
  assert.equal(stream.headers.get('access-control-allow-origin'), 'http://127.0.0.1:8770')
  const reader = stream.body.getReader()
  await reader.read() // connection comment
  assert.equal(bridge._snapshot().mouthClients, 1)
  await post('/mouth', { value: 37 })
  const event = await reader.read()
  assert.match(new TextDecoder().decode(event.value), /data: 37\n\n/)
  ac.abort()

  // 批次包络：一次 POST 下发整段口型，前端按本地时钟逐帧消费。
  const ac2 = new AbortController()
  const stream2 = await fetch(base + '/mouth-stream', { signal: ac2.signal, headers: { Origin: 'http://127.0.0.1:8770' } })
  const reader2 = stream2.body.getReader()
  await reader2.read()
  assert.equal((await post('/mouth-batch', { points: [[0, 10], [40, 80], [120, 0]] })).status, 200)
  const planFrame = new TextDecoder().decode((await reader2.read()).value)
  assert.match(planFrame, /^data: /)
  assert.deepEqual(JSON.parse(planFrame.replace('data: ', '').trim()).plan, [[0, 10], [40, 80], [120, 0]])
  assert.equal((await post('/mouth-batch', { points: [] })).status, 400)
  assert.equal((await post('/mouth-batch', { points: [[10, 5], [5, 6]] })).status, 400)
  assert.equal((await post('/mouth-batch', { points: [[0, 101]] })).status, 400)
  ac2.abort()

  console.log('全部通过')
} finally {
  await bridge.close()
}
