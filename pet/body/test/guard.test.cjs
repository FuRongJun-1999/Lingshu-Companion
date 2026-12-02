/**
 * body/test/guard.test.cjs —— 控制口来源校验
 */
const path = require('path')
const g = require(path.join(__dirname, '..', 'core', 'guard.js'))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; return }
  fail++
  fails.push(name + (detail ? ' — ' + detail : ''))
}

// ── Origin ──
ok('无 Origin（本机脚本）放行', g.originOk(undefined) === true)
ok('file:// 页面放行', g.originOk('null') === true)
ok('回环放行', g.originOk('http://127.0.0.1:8791') === true)
ok('localhost 放行', g.originOk('http://localhost:3000') === true)
ok('外站拒绝', g.originOk('https://evil.com') === false)
ok('外站带端口拒绝', g.originOk('https://evil.com:8443') === false)
ok('伪造回环前缀拒绝', g.originOk('http://127.0.0.1.evil.com') === false)
ok('http 协议走私拒绝', g.originOk('http://127.0.0.2') === false)

// ── 变更授权 ──
ok('无头拒绝', g.mutationOk({}) === false)
ok('只有头放行', g.mutationOk({ 'x-body-action': '1' }) === true)
ok('头+null 放行', g.mutationOk({ 'x-body-action': '1', origin: 'null' }) === true)
ok('头+回环放行', g.mutationOk({ 'x-body-action': '1', origin: 'http://127.0.0.1:8791' }) === true)
ok('头+外站拒绝', g.mutationOk({ 'x-body-action': '1', origin: 'https://evil.com' }) === false)
ok('外站+无头拒绝', g.mutationOk({ origin: 'https://evil.com' }) === false)
ok('头值不对拒绝', g.mutationOk({ 'x-body-action': 'true' }) === false)
ok('大小写头名放行', g.mutationOk({ 'X-Body-Action': '1' }) === true)
const uiOrigin = 'http://127.0.0.1:8770'
ok('桌宠 UI 可预检变更 POST', g.preflightOk(uiOrigin, '/fit', 'POST', ['x-body-action'], uiOrigin))
ok('桌宠 UI 可预检只读 GET', g.preflightOk(uiOrigin, '/state', 'GET', ['X-Body-Action'], uiOrigin))
ok('其它 loopback Origin 不可预检', !g.preflightOk('http://localhost:3000', '/hide', 'POST', ['x-body-action'], uiOrigin))
ok('mutation GET 不可预检', !g.preflightOk(uiOrigin, '/hide', 'GET', ['x-body-action'], uiOrigin))
ok('额外头不可预检', !g.preflightOk(uiOrigin, '/hide', 'POST', ['x-body-action', 'authorization'], uiOrigin))
ok('无必要请求头不可预检', !g.preflightOk(uiOrigin, '/hide', 'POST', [], uiOrigin))
ok('mutation 只接受 POST', g.mutationMethodOk('POST') === true)
ok('mutation 拒绝 GET', g.mutationMethodOk('GET') === false)
ok('mutation 拒绝 HEAD', g.mutationMethodOk('HEAD') === false)

// ── 端点分类 ──
ok('/state 是只读', g.isMutating('/state') === false)
ok('/hide 是变更', g.isMutating('/hide') === true)
ok('/open 是变更', g.isMutating('/open') === true)
ok('/fit 是变更', g.isMutating('/fit') === true)
ok('/move 是变更', g.isMutating('/move') === true)
ok('/cfg 是变更', g.isMutating('/cfg') === true)
ok('未知路径不当变更', g.isMutating('/whatever') === false)

// ── ACAO 回显 ──
ok('外站不回显 ACAO', g.allowOrigin('https://evil.com') === null)
ok('回环回显', g.allowOrigin('http://127.0.0.1:8791') === 'http://127.0.0.1:8791')

console.log('')
if (fail === 0) {
  console.log('全部通过: ' + pass + ' 项')
  process.exit(0)
} else {
  console.log('通过 ' + pass + '，失败 ' + fail)
  fails.forEach((f) => console.log('  ✗ ' + f))
  process.exit(1)
}
