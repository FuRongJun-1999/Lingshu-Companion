/**
 * body/test/core.test.cjs —— 核心模块离线测试
 * 不需要 Electron / Live2D / DOM。直接跑： node body/test/core.test.cjs
 */
const path = require('path')
const mouthMod = require(path.join(__dirname, '..', 'core', 'mouth.js'))
const poseMod = require(path.join(__dirname, '..', 'core', 'pose.js'))
const fpsMod = require(path.join(__dirname, '..', 'core', 'fps.js'))
const idleMod = require(path.join(__dirname, '..', 'core', 'idle.js'))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; return }
  fail++
  fails.push(name + (detail ? ' — ' + detail : ''))
}
function near(a, b, eps) { return Math.abs(a - b) <= (eps == null ? 1e-6 : eps) }

// ───────── mouth ─────────
;(function () {
  const m = mouthMod.createMouth()
  m.set(100)
  let v = 0
  for (let i = 0; i < 40; i++) v = m.tick()
  ok('mouth 全开收敛到 1', near(v, 1, 0.01), 'got ' + v)

  m.set(0)
  for (let i = 0; i < 80; i++) v = m.tick()
  ok('mouth 归零', v === 0, 'got ' + v)

  m.set('abc')
  ok('mouth 非法输入不污染', m.target() === 0, 'target=' + m.target())

  // 张快闭慢：从 0 到 1 的第一帧涨幅 > 从 1 到 0 的第一帧跌幅
  const m2 = mouthMod.createMouth()
  m2.set(100); const up = m2.tick()
  m2.set(0);   const down = 1 - m2.tick()
  ok('mouth 张比闭快', up > down, 'up=' + up.toFixed(3) + ' down=' + down.toFixed(3))

  m.set(150)
  ok('mouth 上限截断', m.target() === 1, 'target=' + m.target())
})()

// ───────── pose ─────────
;(function () {
  let clock = 1000
  const store = { ParamAngleX: 5 }
  const p = poseMod.createPose({
    getParam: (k) => store[k] || 0,
    now: () => clock
  })
  ok('pose 空参数返回 false', p.apply({}, 500) === false)

  p.apply({ ParamAngleX: 25 }, 600)
  ok('pose 应用后 active', p.active() === true)

  const written = {}
  p.tick((k, v) => { written[k] = v })
  ok('pose 写回目标值', written.ParamAngleX === 25, JSON.stringify(written))

  clock += 700                       // 过期
  const written2 = {}
  p.tick((k, v) => { written2[k] = v })
  ok('pose 过期还原原值', written2.ParamAngleX === 5, JSON.stringify(written2))
  ok('pose 过期后清空', Object.keys(p.params()).length === 0)

  // 最小保持时间
  clock = 2000
  p.apply({ ParamAngleY: 3 }, 10)
  ok('pose 最小保持 300ms', p.snapshot().until === 2300, 'until=' + p.snapshot().until)
})()

// ───────── fps ─────────
;(function () {
  let clock = 0
  const applied = []
  const f = fpsMod.createFps({ applyFps: (n) => applied.push(n), now: () => clock })

  ok('fps 初始满帧', f.current() === 60)
  f.onBlur()
  ok('fps 失焦降 20', f.current() === 20, 'cur=' + f.current())

  clock += 31000
  f.pollIdle(false)
  ok('fps 空闲 30s 降 8', f.current() === 8, 'cur=' + f.current())

  f.onFocus()
  ok('fps 回满帧', f.current() === 60)

  clock += 31000
  const r = f.pollIdle(true)
  ok('fps 有焦点不降', r === 60, 'cur=' + r)
})()

// ───────── idle ─────────
;(function () {
  const written = {}
  const exprs = []
  let seed = 0
  const idl = idleMod.createIdle({
    setParam: (k, v) => { written[k] = v },
    setExpression: (n) => exprs.push(n),
    random: () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280 }
  })

  idl.tick(1000, { poseActive: false })

  const mustHave = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX',
    'LEar1', 'REar1', 'LEar2', 'LEar3', 'Hat2pha', 'Hat2phB', 'Hat2phC', 'Hat2phD',
    'Hat_XA', 'Hat_YA', 'FrontHairX1', 'FrontHairX4', 'FrontHairY1', 'FrontHairY4',
    'ShoulderY', 'ParamEyeBallX', 'ParamEyeBallY']
  const missing = mustHave.filter((k) => !(k in written))
  ok('idle 写全所有参数', missing.length === 0, '缺: ' + missing.join(','))

  // 范围检查：呆毛/耳朵/头发是 ±1，头是 ±30
  const inRange = (k, lim) => Math.abs(written[k]) <= lim + 1e-9
  ok('idle 头角不超 ±30', inRange('ParamAngleX', 30) && inRange('ParamAngleY', 30) && inRange('ParamAngleZ', 30),
    'X=' + written.ParamAngleX)
  ok('idle 耳朵不超 ±1', inRange('LEar1', 1) && inRange('REar1', 1))
  ok('idle 呆毛不超 ±1', ['Hat2pha', 'Hat2phB', 'Hat2phC', 'Hat2phD'].every((k) => inRange(k, 1)),
    'pha=' + written.Hat2pha)
  ok('idle 头发限幅 ±0.8', ['FrontHairX1', 'FrontHairX4', 'FrontHairY1', 'FrontHairY4'].every((k) => inRange(k, 0.8001)))

  // 姿态激活时不抢参数
  const w2 = {}
  const idl2 = idleMod.createIdle({
    setParam: (k, v) => { w2[k] = v },
    setExpression: () => {},
    random: () => 0.5
  })
  idl2.tick(1000, { poseActive: true })
  ok('idle 姿态时不写头角', !('ParamAngleX' in w2), '写了: ' + Object.keys(w2).join(','))
  ok('idle 姿态时不写视线', !('ParamEyeBallX' in w2))

  // 禁用后不写
  const w3 = {}
  const idl3 = idleMod.createIdle({ setParam: (k, v) => { w3[k] = v }, setExpression: () => {}, random: () => 0.5 })
  idl3.setEnabled(false)
  idl3.tick(1000, {})
  ok('idle 禁用后不写', Object.keys(w3).length === 0)

  // 表情轮换：先换一个，再回默认
  const ex = []
  let t = 20000
  const idl4 = idleMod.createIdle({
    setParam: () => {}, setExpression: (n) => ex.push(n), random: () => 0.9
  })
  idl4.tick(t, {})
  ok('idle 到点换表情', ex.length === 1 && idleMod.IDLE_EXPRS.includes(ex[0]), JSON.stringify(ex))
  t += 6000
  idl4.tick(t, {})
  ok('idle 表情到期回默认', ex.length === 2 && ex[1] === idleMod.DEFAULT_EXPR, JSON.stringify(ex))
})()

// ───────── 结果 ─────────
console.log('')
if (fail === 0) {
  console.log('全部通过: ' + pass + ' 项')
  process.exit(0)
} else {
  console.log('通过 ' + pass + '，失败 ' + fail)
  fails.forEach((f) => console.log('  ✗ ' + f))
  process.exit(1)
}
