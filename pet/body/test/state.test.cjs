/**
 * body/test/state.test.cjs —— 状态校验 + 落盘
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const stateMod = require(path.join(__dirname, '..', 'core', 'state.js'))
const storeMod = require(path.join(__dirname, '..', 'adapters', 'store.js'))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; return }
  fail++
  fails.push(name + (detail ? ' — ' + detail : ''))
}

// ───────── state: sanitize ─────────
;(function () {
  const d = stateMod.defaultCfg()
  ok('默认值完整', d.zoom === 1.6 && d.viewY === 0.62 && d.fps === 60 &&
    d.blink === true && d.idle === true, JSON.stringify(d))

  ok('非法字符串回默认', stateMod.sanitizeCfg({ zoom: 'abc' }).zoom === 1.6)
  ok('NaN 回默认', stateMod.sanitizeCfg({ zoom: NaN }).zoom === 1.6)
  ok('超上限夹回', stateMod.sanitizeCfg({ zoom: 999 }).zoom === 5)
  ok('低于下限夹回', stateMod.sanitizeCfg({ fps: -5 }).fps === 0)
  ok('boolean 类型守得住', stateMod.sanitizeCfg({ blink: 'yes' }).blink === true)
  ok('boolean false 保留', stateMod.sanitizeCfg({ blink: false }).blink === false)
  ok('未知键被丢弃', !('evil' in stateMod.sanitizeCfg({ evil: 1 })))
  ok('null 入参安全', stateMod.sanitizeCfg(null).zoom === 1.6)
  ok('字符串数字可转', stateMod.sanitizeCfg({ zoom: '2.5' }).zoom === 2.5)
})()

// ───────── state: decode ─────────
;(function () {
  const r1 = stateMod.decode(null)
  ok('null → 不 ok 但有默认值', r1.ok === false && r1.cfg.zoom === 1.6)

  const r2 = stateMod.decode('{bad json')
  ok('坏 JSON → 不 ok 但有默认值', r2.ok === false && r2.cfg.zoom === 1.6)

  const r3 = stateMod.decode({ v: 1, cfg: { zoom: 2.5 } })
  ok('正常解码', r3.ok === true && r3.cfg.zoom === 2.5)

  const r4 = stateMod.decode({ v: 99, cfg: { zoom: 2.5 } })
  ok('版本不认识但尽量保留 cfg', r4.ok === false && r4.cfg.zoom === 2.5)

  const r5 = stateMod.decode({ v: 1, cfg: { zoom: 99 } })
  ok('解码时也夹范围', r5.cfg.zoom === 5)

  const r6 = stateMod.decode({ v: 1, cfg: {}, body: { x: 1 } })
  ok('body 透传', r6.body && r6.body.x === 1)
})()

// ───────── state: encode / sameCfg ─────────
;(function () {
  const e = stateMod.encode({ zoom: 2 })
  ok('编码带版本号', e.v === stateMod.VERSION)
  ok('编码带时间', typeof e.ts === 'number' && e.ts > 0)
  ok('编码时会校正', e.cfg.zoom === 2 && e.cfg.fps === 60)

  ok('相同 cfg 判等', stateMod.sameCfg({ zoom: 2 }, { zoom: 2 }) === true)
  ok('不同 cfg 判不等', stateMod.sameCfg({ zoom: 2 }, { zoom: 3 }) === false)
  ok('缺字段按默认判等', stateMod.sameCfg({ zoom: 2 }, { zoom: 2, fps: 60 }) === true)
})()

// ───────── state: pickCfg（缺省参数不能变 0）─────────
;(function () {
  const p1 = stateMod.pickCfg({ zoom: '2.2', viewY: null, fps: null })
  ok('只挑传了的字段', p1.zoom === 2.2 && !('viewY' in p1) && !('fps' in p1), JSON.stringify(p1))

  const p2 = stateMod.pickCfg({ zoom: null, viewY: '', fps: '30' })
  ok('null 和空串都跳过', !('zoom' in p2) && !('viewY' in p2) && p2.fps === 30, JSON.stringify(p2))

  const p3 = stateMod.pickCfg({ blink: '0', idle: '1' })
  ok('布尔参数', p3.blink === false && p3.idle === true, JSON.stringify(p3))

  const p4 = stateMod.pickCfg({ blink: null })
  ok('缺省布尔不写', !('blink' in p4))

  const p5 = stateMod.pickCfg({ zoom: 'abc' })
  ok('非数字跳过', !('zoom' in p5), JSON.stringify(p5))

  ok('全空给空对象', Object.keys(stateMod.pickCfg({})).length === 0)
})()

// ───────── store ─────────
;(function () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'body-store-'))
  const file = path.join(dir, 'pet-state.json')

  const errors = []
  const s = storeMod.createFileStore(file, { debounceMs: 10, onError: (m) => errors.push(m) })

  ok('文件不存在时 load 返回 null', s.load() === null)

  s.save({ v: 1, cfg: { zoom: 2 } })
  ok('save 后还没落盘（防抖中）', !fs.existsSync(file))
  s.flush()
  ok('flush 后文件存在', fs.existsSync(file))
  ok('无 .tmp 残留', !fs.existsSync(file + '.tmp'))

  const back = s.load()
  ok('读回来一致', back && back.cfg.zoom === 2)

  // 防抖：连续 save 只写一次
  const before = s.stats().writes
  s.save({ v: 1, cfg: { zoom: 3 } })
  s.save({ v: 1, cfg: { zoom: 4 } })
  s.save({ v: 1, cfg: { zoom: 5 } })
  s.flush()
  ok('防抖合并成一次写', s.stats().writes === before + 1, 'writes=' + s.stats().writes)
  ok('防抖取最后一次', s.load().cfg.zoom === 5)

  // 坏文件隔离
  fs.writeFileSync(file, '{ 这不是 JSON', 'utf8')
  const bad = s.load()
  ok('坏文件 load 返回 null', bad === null)
  const corrupted = fs.readdirSync(dir).filter((f) => f.includes('corrupt'))
  ok('坏文件被改名隔离', corrupted.length === 1, JSON.stringify(fs.readdirSync(dir)))
  ok('坏文件报错留痕', errors.some((e) => e.includes('读取失败')), JSON.stringify(errors))

  fs.rmSync(dir, { recursive: true, force: true })
})()

// ───────── store: 写入失败不抛 ─────────
;(function () {
  const errors = []
  const s = storeMod.createFileStore('Z:\\不存在的盘\\x.json', {
    debounceMs: 0, onError: (m) => errors.push(m)
  })
  s.save({ v: 1 })
  const okResult = s.flush()
  ok('写失败返回 false 不抛异常', okResult === false)
  ok('写失败有错误记录', errors.length > 0 && !!s.stats().lastError, JSON.stringify(errors))
})()

console.log('')
if (fail === 0) {
  console.log('全部通过: ' + pass + ' 项')
  process.exit(0)
} else {
  console.log('通过 ' + pass + '，失败 ' + fail)
  fails.forEach((f) => console.log('  ✗ ' + f))
  process.exit(1)
}
