/**
 * body/test/server.test.cjs —— 静态服务
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createStaticServer, resolveSafe } = require(path.join(__dirname, '..', '..', 'static-server.js'))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; return }
  fail++
  fails.push(name + (detail ? ' — ' + detail : ''))
}

async function main() {
  // ── resolveSafe 单元 ──
  const root = path.resolve(os.tmpdir(), 'sr-root')
  // 安全性质是「永不越界」，不是「见到 .. 就拒」：
  // /../../etc/passwd 会被 normalize 钳制成 <root>/etc/passwd，仍在根内
  const inside = (p) => p === null || p === root || p.startsWith(root + path.sep)
  ok('普通路径放行', resolveSafe(root, '/a/b.js') !== null)
  ok('穿越不越界', inside(resolveSafe(root, '/../../etc/passwd')),
    String(resolveSafe(root, '/../../etc/passwd')))
  ok('内嵌穿越不越界', inside(resolveSafe(root, '/a/../../../x')),
    String(resolveSafe(root, '/a/../../../x')))
  ok('深层穿越不越界', inside(resolveSafe(root, '/a/b/../../../../../win.ini')))
  ok('NUL 被拒', resolveSafe(root, '/a' + String.fromCharCode(0) + '.js') === null)
  ok('坏编码被拒', resolveSafe(root, '/%zz') === null)

  // 关键：任何输入都不能解析到根外
  let escaped = 0
  for (const probe of ['/..', '/../..', '/a/../../b', '/%2e%2e/%2e%2e/x', '/....//x', '/a//../..']) {
    const p = resolveSafe(root, probe)
    if (p !== null && !inside(p)) { escaped++; console.log('   越界:', probe, '→', p) }
  }
  ok('六种探针都没越界', escaped === 0, '逃逸 ' + escaped + ' 次')

  // ── 起一个真服务 ──
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-'))
  const petDir = path.join(dir, 'pet')
  const stageDir = path.join(dir, 'stage')
  fs.mkdirSync(path.join(petDir, 'renderer'), { recursive: true })
  fs.mkdirSync(path.join(stageDir, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(petDir, 'renderer', 'model.html'), '<h1>hi</h1>', 'utf8')
  fs.writeFileSync(path.join(stageDir, 'lib', 'pixi.min.js'), 'window.PIXI=1', 'utf8')
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'TOP-SECRET', 'utf8')

  const srv = createStaticServer({
    mounts: [
      { prefix: '/pet', root: petDir },
      { prefix: '/', root: stageDir },
    ],
  })
  const info = await srv.start([0])
  const base = 'http://127.0.0.1:' + info.port
  ok('绑定到临时端口', info.port > 0, String(info.port))

  const get = async (p, opt) => {
    const r = await fetch(base + p, opt)
    return { status: r.status, type: r.headers.get('content-type'), body: await r.text() }
  }

  const h = await get('/pet/renderer/model.html')
  ok('页面 200', h.status === 200, String(h.status))
  ok('页面 MIME 正确', (h.type || '').includes('text/html'), h.type)
  ok('页面内容正确', h.body.includes('hi'))

  const j = await get('/lib/pixi.min.js')
  ok('库 200', j.status === 200, String(j.status))
  ok('库 MIME 正确', (j.type || '').includes('javascript'), j.type)

  // 越界：/pet 挂载下用 ../ 想跑出根
  const trav1 = await get('/pet/../../secret.txt')
  ok('URL 层穿越被拦', trav1.status === 403 || trav1.status === 404, String(trav1.status))
  ok('穿越没拿到内容', !trav1.body.includes('TOP-SECRET'), trav1.body.slice(0, 40))

  const trav2 = await get('/pet/%2e%2e/%2e%2e/secret.txt')
  ok('编码穿越被拦', trav2.status === 403 || trav2.status === 404, String(trav2.status))
  ok('编码穿越没拿到内容', !trav2.body.includes('TOP-SECRET'))

  // 兜底挂载点不能读到同级的 secret.txt
  const trav3 = await get('/../secret.txt')
  ok('兜底挂载也拦得住', trav3.status === 403 || trav3.status === 404, String(trav3.status))

  const dirReq = await get('/pet/')
  ok('目录不列举', dirReq.status === 403, String(dirReq.status))

  const miss = await get('/pet/nope.js')
  ok('不存在 404', miss.status === 404, String(miss.status))

  const head = await fetch(base + '/pet/renderer/model.html', { method: 'HEAD' })
  ok('HEAD 200 且无体', head.status === 200 && (await head.text()) === '')

  const post = await fetch(base + '/pet/renderer/model.html', { method: 'POST' })
  ok('POST 405', post.status === 405, String(post.status))

  const nosniff = await fetch(base + '/lib/pixi.min.js')
  ok('带 nosniff', nosniff.headers.get('x-content-type-options') === 'nosniff')

  await srv.close()
  fs.rmSync(dir, { recursive: true, force: true })

  // ── 端口占用时能换一个 ──
  const s1 = createStaticServer({ mounts: [{ prefix: '/', root: stageDir }] })
  const i1 = await s1.start([0])
  const s2 = createStaticServer({ mounts: [{ prefix: '/', root: stageDir }] })
  // 0 每次都会分配新端口，所以这里验证「指定端口被占则换下一个」
  const i2 = await s2.start([i1.port, 0])
  ok('端口被占时换下一个', i2.port !== i1.port, i1.port + ' → ' + i2.port)
  await s1.close()
  await s2.close()

  console.log('')
  if (fail === 0) { console.log('全部通过: ' + pass + ' 项'); process.exit(0) }
  console.log('通过 ' + pass + '，失败 ' + fail)
  fails.forEach((f) => console.log('  ✗ ' + f))
  process.exit(1)
}

main().catch((e) => { console.error(e); process.exit(1) })
