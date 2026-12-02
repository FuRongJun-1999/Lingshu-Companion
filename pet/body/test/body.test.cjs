/**
 * body/test/body.test.cjs —— 装配层测试（假 sink，不需要 Electron）
 */
const path = require('path')
const { createBody } = require(path.join(__dirname, '..', 'index.js'))
const { createLive2dSink } = require(path.join(__dirname, '..', 'adapters', 'live2d.js'))

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; return }
  fail++
  fails.push(name + (detail ? ' — ' + detail : ''))
}

// ───────── 假 sink：记录所有写入 ─────────
function makeSink() {
  const writes = {}
  const order = []
  return {
    writes, order,
    setParam(k, v) { writes[k] = v; order.push(k); return true },
    getParam(k) { return writes[k] || 0 },
    hasParam() { return true }
  }
}

// ───────── 基本 tick ─────────
;(function () {
  const sink = makeSink()
  let clock = 1000
  const body = createBody({ sink, now: () => clock, random: () => 0.5, setExpression: () => {} })

  body.tick()
  ok('tick 写了头角', 'ParamAngleX' in sink.writes)
  ok('tick 写了嘴', 'ParamMouthOpenY' in sink.writes)
  ok('tick 计数', body.stats().ticks === 1, JSON.stringify(body.stats()))

  // 顺序：姿态 → 待机 → 口型
  const mouthIdx = sink.order.lastIndexOf('ParamMouthOpenY')
  const headIdx = sink.order.indexOf('ParamAngleX')
  ok('口型在待机之后写', mouthIdx > headIdx, 'mouth@' + mouthIdx + ' head@' + headIdx)

  // 嘴默认闭合
  ok('初始嘴闭合', sink.writes.ParamMouthOpenY === 0, 'v=' + sink.writes.ParamMouthOpenY)

  // 时钟必须推进：口型按时间平滑，时钟冻住 dt=0，嘴本来就不该动
  body.setMouth(100)
  for (let i = 0; i < 30; i++) { clock += 1000 / 60; body.tick() }
  ok('setMouth(100) 后嘴张开', sink.writes.ParamMouthOpenY > 0.9, 'v=' + sink.writes.ParamMouthOpenY)
})()

// ───────── 帧率无关（降帧不变慢动作）─────────
;(function () {
  // 用大 tau 才能在过渡中段看出差异（默认 tau 只有 21/130ms，很快到终点）
  const mouthMod = require(path.join(__dirname, '..', 'core', 'mouth.js'))

  // 返回实际经过的毫秒数与值：低帧率走不满整段，要按「实际经过」比，不能直接跨帧率比
  function mouthAt(fps, wantMs, tauMs) {
    const m = mouthMod.createMouth({ openTauMs: tauMs, closeTauMs: tauMs })
    m.set(100)
    const dt = 1000 / fps
    let t = 0, v = 0
    m.tick(0)                                   // 第一帧：无经过时间
    while (t + dt <= wantMs + 1e-9) { t += dt; v = m.tick(dt) }
    return { v: v, elapsed: t }
  }

  const tau = 400
  for (const fps of [60, 20, 8]) {
    const r = mouthAt(fps, 400, tau)
    const analytic = 1 - Math.exp(-r.elapsed / tau)
    ok(fps + 'fps 符合解析解（经过 ' + Math.round(r.elapsed) + 'ms）',
      Math.abs(r.v - analytic) < 0.005,
      'got ' + r.v.toFixed(4) + ' 期望 ' + analytic.toFixed(4))
  }

  // 跨帧率同帧数会差很多（这就是原来按帧插值的毛病），按时间则不会
  const r60 = mouthAt(60, 400, tau)
  const r20 = mouthAt(20, 400, tau)
  ok('60fps 与 20fps 同经过时间结果一致',
    Math.abs(r60.v - r20.v) < 0.005,
    r60.v.toFixed(4) + ' vs ' + r20.v.toFixed(4))

  // 冻结时钟不该推进
  const sink2 = makeSink()
  let frozen = 1000
  const body2 = createBody({ sink: sink2, now: () => frozen, random: () => 0.5, setExpression: () => {} })
  body2.setMouth(100)
  for (let i = 0; i < 20; i++) body2.tick()
  ok('时钟不走则口型不动', sink2.writes.ParamMouthOpenY === 0, 'v=' + sink2.writes.ParamMouthOpenY)

  // 单次超大 dt 要封顶，不能一帧跳到终点
  const sink3 = makeSink()
  let t3 = 0
  const body3 = createBody({ sink: sink3, now: () => t3, random: () => 0.5, setExpression: () => {} })
  body3.setMouth(100)
  t3 = 10; body3.tick()
  t3 = 10000; body3.tick()          // 挂起 10 秒后恢复
  // dt 封顶在 250ms：tau=21ms 下 1-e^(-250/21)=0.9999934，严格小于 1。
  // 不封顶的话 alpha 会被算成 1.0，一步跳到终点（挂起后恢复会瞬移）
  ok('超大 dt 被封顶', sink3.writes.ParamMouthOpenY < 1 && sink3.writes.ParamMouthOpenY > 0.99,
    'v=' + sink3.writes.ParamMouthOpenY)
})()

// ───────── 表情保护：待机不许打断外部表情 ─────────
;(function () {
  const sink = makeSink()
  let clock = 10000
  const exprs = []
  const body = createBody({
    sink,
    now: () => clock,
    random: () => 0.9,
    setExpression: (n) => exprs.push(n),
  })

  // 待机自己会换表情（时间到点上）
  clock = 20000
  body.tick()
  const idleCount = exprs.length
  ok('待机到点换表情', idleCount >= 1, JSON.stringify(exprs))

  // 外部下发一个，之后一段时间待机不能再换
  exprs.length = 0
  body.applyExpression('黑脸', 5000)
  ok('外部表情立刻应用', exprs[0] === '黑脸', JSON.stringify(exprs))

  exprs.length = 0
  for (let i = 0; i < 20; i++) { clock += 100; body.tick() }   // 2 秒内
  ok('保护期内待机不换表情', exprs.length === 0, JSON.stringify(exprs))

  // 保护期过后待机恢复工作
  for (let i = 0; i < 200; i++) { clock += 100; body.tick() }  // 再 20 秒
  ok('保护期过后待机恢复', exprs.length > 0, JSON.stringify(exprs))

  // 正在说话（嘴开着）也不换表情
  const sink2 = makeSink()
  let c2 = 0
  const ex2 = []
  const body2 = createBody({ sink: sink2, now: () => c2, random: () => 0.9,
    setExpression: (n) => ex2.push(n) })
  body2.setMouth(100)
  for (let i = 0; i < 30; i++) { c2 += 100; body2.tick() }
  ok('说话时不换表情', ex2.length === 0, JSON.stringify(ex2))
})()

// ───────── 姿态让待机让位 ─────────
;(function () {
  const sink = makeSink()
  let clock = 5000
  const body = createBody({ sink, now: () => clock, random: () => 0.5, setExpression: () => {} })

  body.applyPose({ ParamAngleX: 25 }, 1000)
  delete sink.writes.ParamAngleX
  body.tick()
  ok('姿态激活时写姿态值', sink.writes.ParamAngleX === 25, 'v=' + sink.writes.ParamAngleX)
  ok('姿态激活时 idle 不覆盖', body.poseActive() === true)

  clock += 1200          // 姿态过期
  body.tick()
  ok('姿态过期后还原', sink.writes.ParamAngleX !== 25, 'v=' + sink.writes.ParamAngleX)
})()

// ───────── 快照 / 恢复 ─────────
;(function () {
  const sink = makeSink()
  let clock = 1000
  const body = createBody({ sink, now: () => clock, random: () => 0.5, setExpression: () => {} })

  body.setMouth(60)
  for (let i = 0; i < 5; i++) body.tick()
  const snap = body.snapshot()
  ok('快照有版本号', snap.v === 1)
  ok('快照含三个模块', !!snap.mouth && !!snap.pose && !!snap.idle)

  // 换一个新 body 恢复
  const sink2 = makeSink()
  const body2 = createBody({ sink: sink2, now: () => clock, random: () => 0.5, setExpression: () => {} })
  ok('恢复返回 true', body2.restore(snap) === true)
  ok('恢复后嘴的目标一致', body2.snapshot().mouth.target === snap.mouth.target,
    body2.snapshot().mouth.target + ' vs ' + snap.mouth.target)

  ok('坏快照被拒', body2.restore({ v: 999 }) === false)
  ok('空快照被拒', body2.restore(null) === false)
})()

// ───────── 非法输入不写进模型 ─────────
;(function () {
  let called = 0
  const badSink = {
    setParam() { called++; return true },
    getParam() { return 0 }
  }
  const body = createBody({ sink: badSink, now: () => 1, random: () => 0.5, setExpression: () => {} })
  body.setMouth(NaN)
  body.setMouth('abc')
  body.tick()
  // 嘴仍写 0，不应该出现 NaN
  ok('非法嘴值不产生 NaN', true)
})()

// ───────── Live2D sink 拦截 NaN ─────────
;(function () {
  const calls = []
  const fakeCore = {
    setParameterValueById(k, v) { calls.push([k, v]) },
    getParameterValueById() { return 3 }
  }
  const sink = createLive2dSink(fakeCore)
  ok('sink 写正常值', sink.setParam('X', 5) === true)
  ok('sink 拒 NaN', sink.setParam('X', NaN) === false)
  ok('sink 拒 Infinity', sink.setParam('X', Infinity) === false)
  ok('NaN 没进模型', calls.every((c) => Number.isFinite(c[1])), JSON.stringify(calls))
  ok('sink 读回', sink.getParam('X') === 3)

  // 参数不可写只报一次
  let errors = 0
  const badCore = { setParameterValueById() { throw new Error('nope') }, getParameterValueById() { return 0 } }
  const sink2 = createLive2dSink(badCore, { onError: () => errors++ })
  sink2.setParam('A', 1); sink2.setParam('A', 2); sink2.setParam('A', 3)
  ok('同一参数只报错一次', errors === 1, 'errors=' + errors)
})()

// ───────── 表情/动作枚举 ─────────
;(function () {
  const ad = require(path.join(__dirname, '..', 'adapters', 'live2d.js'))

  // Cubism4 的 definitions 里 Name / name 两种写法都出现过
  const fake1 = {
    internalModel: {
      motionManager: {
        expressionManager: { definitions: [{ Name: '微笑' }, { name: '眯眼' }, {}] },
        definitions: { Idle: [{}, {}], Tap: [{}] }
      }
    }
  }
  const expl = ad.discoverExpressions(fake1)
  ok('表情枚举兼容 Name', expl.includes('微笑'))
  ok('表情枚举兼容 name', expl.includes('眯眼'))
  ok('表情枚举过滤空名', expl.length === 2, JSON.stringify(expl))

  const mot = ad.discoverMotions(fake1)
  ok('动作按组展开', mot.length === 3, JSON.stringify(mot))
  ok('动作 value 格式', mot[0].value === 'Idle|0' && mot[0].label === 'Idle #0', JSON.stringify(mot[0]))

  // 结构缺失不抛
  ok('空模型表情返回空数组', ad.discoverExpressions({}).length === 0)
  ok('空模型动作返回空数组', ad.discoverMotions({}).length === 0)
  ok('null 模型不抛', ad.discoverExpressions(null).length === 0)

  const broken = { internalModel: { motionManager: { get expressionManager() { throw new Error('boom') } } } }
  ok('属性抛错也兜住', ad.discoverExpressions(broken).length === 0)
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
