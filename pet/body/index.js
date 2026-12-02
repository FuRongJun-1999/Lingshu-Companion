/**
 * body/index.js —— 身体库装配
 *
 * 把 idle / pose / mouth 串成每帧一次 tick，顺序与原实现一致：
 *   pose（先占位） → idle（让位给姿态） → mouth（最后写嘴）
 *
 * 用法（浏览器）：
 *   const body = createBody({ sink: createLive2dSink(coreModel), setExpression })
 *   im.update = (dt, now) => { orig(dt, now); body.tick() }
 *
 * 用法（Node 测试）：传一个假的 sink 就能跑，不需要 Electron。
 */
;(function (root, factory) {
  var mod = factory(
    typeof require === 'function' ? require('./core/mouth.js') : null,
    typeof require === 'function' ? require('./core/pose.js') : null,
    typeof require === 'function' ? require('./core/idle.js') : null
  )
  if (typeof module === 'object' && module.exports) module.exports = mod
  else root.createBody = mod.createBody
})(
  typeof globalThis !== 'undefined' ? globalThis : this,
  function (mouthMod, poseMod, idleMod) {
    'use strict'

    // 浏览器里没有 require，从全局挂载点拿。
    // 注意不能用 this：factory 是普通调用，strict 模式下 this 是 undefined。
    var G = (typeof globalThis !== 'undefined') ? globalThis : {};
    var CORE = (G.BodyCore) || {};
    if (!mouthMod) mouthMod = CORE.mouth || null
    if (!poseMod) poseMod = CORE.pose || null
    if (!idleMod) idleMod = CORE.idle || null
    if (!mouthMod || !poseMod || !idleMod) {
      throw new Error('body: 核心模块缺失（先加载 core/mouth.js、core/pose.js、core/idle.js）')
    }

    var DEF_EXPR_HOLD_MS = 6000   // 外部表情的默认保护期

    var DEFAULT_NOW = function () {
      return (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now()
    }

    function createBody(opts) {
      opts = opts || {}
      var sink = opts.sink
      if (!sink || typeof sink.setParam !== 'function') {
        throw new Error('body: 需要 sink.setParam(name, value)')
      }
      var now = opts.now || DEFAULT_NOW

      var mouth = mouthMod.createMouth(opts.mouth)
      var pose = poseMod.createPose({ getParam: sink.getParam, now: now })
      var idle = idleMod.createIdle({
        setParam: sink.setParam,
        setExpression: opts.setExpression || function () {},
        random: opts.random,
        enabled: opts.idleEnabled !== false
      })

      var stats = { ticks: 0, paramWrites: 0 }
      var lastTs = 0
      var MAX_DT_MS = 250     // 挂起/最小化后恢复时别一次补太多

      function tick(nowMs) {
        var t = (nowMs == null) ? now() : nowMs
        // dt 必须传下去：口型和视线都按时间平滑，8fps 降帧时靠它保正确
        // 第一帧没有上一帧时间戳 → dt 记 0（时间没走就不推进），
        // 比给个标称 16.67ms 更老实：时钟冻住时不该有任何位移
        var dt = lastTs ? Math.min(Math.max(t - lastTs, 0), MAX_DT_MS) : 0
        lastTs = t
        // 顺序不能变：姿态先写，待机看到 active 会让位，口型最后落
        try { pose.tick(sink.setParam) } catch (e) { if (opts.onError) opts.onError('pose: ' + e.message) }
        // speaking：嘴还张着就不换表情，别把台词说到一半的表情换掉
        var speaking = mouth.target() > 0.01 || mouth.value() > 0.01
        try { idle.tick(t, { poseActive: pose.active(), dtMs: dt, speaking: speaking }) } catch (e) { if (opts.onError) opts.onError('idle: ' + e.message) }
        try { sink.setParam('ParamMouthOpenY', mouth.tick(dt)) } catch (e) { if (opts.onError) opts.onError('mouth: ' + e.message) }
        stats.ticks++
      }

      return {
        tick: tick,
        setMouth: function (v) { mouth.set(v) },
        applyPose: function (params, holdMs) { return pose.apply(params, holdMs) },
        poseActive: function () { return pose.active() },
        setExpression: opts.setExpression || function () {},
        /**
         * 外部下发一个表情：立刻应用，并锁住待机换表情 holdMs 毫秒。
         * 不加这个保护，直播里刚设的表情几秒内就被待机随机换掉。
         */
        applyExpression: function (name, holdMs) {
          var fn = opts.setExpression || function () {}
          var ms = (holdMs == null) ? DEF_EXPR_HOLD_MS : holdMs
          if (idle && idle.holdExpression) idle.holdExpression(now(), ms)
          try { fn(name) } catch (e) { if (opts.onError) opts.onError('expr: ' + e.message) }
          return true
        },
        setIdleEnabled: function (v) { idle.setEnabled(v) },
        idleExpr: function () { return idle.expression() },
        stats: function () { return Object.assign({}, stats) },
        snapshot: function () {
          return {
            v: 1,
            ts: Date.now(),
            mouth: mouth.snapshot(),
            pose: pose.snapshot(),
            idle: idle.snapshot()
          }
        },
        restore: function (s) {
          if (!s || s.v !== 1) return false
          try { mouth.restore(s.mouth) } catch (e) {}
          try { pose.restore(s.pose) } catch (e) {}
          try { idle.restore(s.idle) } catch (e) {}
          return true
        }
      }
    }

    return { createBody: createBody }
  }
)
