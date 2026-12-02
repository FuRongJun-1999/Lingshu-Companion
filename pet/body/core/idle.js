/**
 * body/core/idle.js —— 待机自动活动（帧率无关）
 *
 * 三件事，互不干扰：
 *   ① 头部/身体/耳朵/呆毛/帽子/头发/肩膀：多频率叠加的缓慢摆动
 *   ② 视线游移：每 3~6 秒换注视点，缓慢趋近
 *   ③ 偶尔换个轻表情：每 9~16 秒一次，持续 3~5 秒回默认
 *
 * **两处必须按时间、不能按帧数**（降帧到 8fps 时按帧会变慢动作）：
 *   · 视线趋近：alpha = 1 - exp(-dt/tau)，tau=408ms（等效 60fps 下每帧 0.04）
 *   · 头发惯性：按**时间戳**采样头部历史，滞后 117ms，每层外延 +17ms
 *     原实现是「回溯 N 帧」，8fps 下同样 N 帧 = 长 7.5 倍，甩得像慢放
 *
 * 参数范围坑：ParamAngleX 是 ±30，而呆毛/头发是 ±1，混用会写飞（见 pitfalls.md）。
 *
 * 纯逻辑：不读时钟，now 与 dt 由外部传入，参数通过 setParam 下发。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else { root.BodyCore = root.BodyCore || {}; root.BodyCore.idle = mod }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  var GAZE_TAU_MS = 408          // 等效 60fps 下每帧 0.04
  var HEAD_LAG_MS = 117          // 基础滞后
  var HEAD_LAYER_STEP_MS = 17    // 每层外延
  var HEAD_HIST_MAX_MS = 1000
  var NOMINAL_FRAME_MS = 1000 / 60
  var DEFAULT_EXPR = '默认体型'
  var IDLE_EXPRS = ['微笑', '眯眼', '眨单眼', '挑眉', '笑眼']
  var HEAD_RANGE = 30            // ParamAngleX 满量程，用于归一化到 ±1

  function expAlpha(dtMs, tauMs) {
    if (!(dtMs > 0) || !(tauMs > 0)) return 0
    return 1 - Math.exp(-dtMs / tauMs)
  }

  function createIdle(opts) {
    opts = opts || {}
    var setParam = opts.setParam || function () {}
    var setExpression = opts.setExpression || function () {}
    var random = opts.random || Math.random
    var enabled = opts.enabled !== false

    var headHist = []     // [{t, x, y}]
    var gaze = { x: 0, y: 0 }
    var gazeTarget = { x: 0, y: 0 }
    var nextGazeAt = 0
    var nextExprAt = 0
    var expr = null
    var lastNow = 0
    var exprLockUntil = 0     // 外部下发表情的保护期，期内不换表情

    function rand(a, b) { return a + random() * (b - a) }
    function write(name, value) { try { setParam(name, value) } catch (e) {} }

    function recordHead(now, x, y) {
      headHist.push({ t: now, x: x, y: y })
      var cutoff = now - HEAD_HIST_MAX_MS
      while (headHist.length > 2 && headHist[0].t < cutoff) headHist.shift()
    }

    /** 按时间戳取样：目标时刻落在两帧之间就线性插值。 */
    function sampleHead(targetT) {
      var n = headHist.length
      if (!n) return { x: 0, y: 0 }
      if (targetT <= headHist[0].t) return { x: headHist[0].x, y: headHist[0].y }
      if (targetT >= headHist[n - 1].t) return { x: headHist[n - 1].x, y: headHist[n - 1].y }
      for (var i = n - 2; i >= 0; i--) {
        var a = headHist[i]
        var b = headHist[i + 1]
        if (targetT >= a.t && targetT <= b.t) {
          var span = b.t - a.t
          var k = span > 0 ? (targetT - a.t) / span : 0
          return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }
        }
      }
      return { x: headHist[n - 1].x, y: headHist[n - 1].y }
    }

    /**
     * @param {number} nowMs 当前时间（毫秒）
     * @param {{poseActive?: boolean, dtMs?: number}} ctx 姿态占用 / 距上一帧毫秒
     */
    function tick(nowMs, ctx) {
      if (!enabled) return
      ctx = ctx || {}
      var dt = Number(ctx.dtMs)
      if (!Number.isFinite(dt) || dt < 0) dt = lastNow ? (nowMs - lastNow) : NOMINAL_FRAME_MS
      lastNow = nowMs
      var poseActive = !!ctx.poseActive

      // ① 摆动。姿态激活时让位，避免两边抢同一批参数
      if (!poseActive) {
        var t = nowMs / 1000
        var hx = Math.sin(t / 5.1 * Math.PI * 2) * 9 + Math.sin(t / 2.3 * Math.PI * 2) * 3
        var hy = Math.sin(t / 6.7 * Math.PI * 2) * 5
        var hz = Math.sin(t / 7.3 * Math.PI * 2) * 7
        write('ParamAngleX', hx)
        write('ParamAngleY', hy)
        write('ParamAngleZ', hz)

        write('ParamBodyAngleX', Math.sin(t / 4.2 * Math.PI * 2) * 6)
        write('ParamBodyAngleZ', Math.sin(t / 5.7 * Math.PI * 2) * 5)

        var e1 = Math.sin(t / 2.6 * Math.PI * 2) * 0.85
        var e2 = Math.sin(t / 2.6 * Math.PI * 2 + 1.1) * 0.75
        var e3 = Math.sin(t / 2.6 * Math.PI * 2 + 2.2) * 0.60
        write('LEar1', e1); write('REar1', e1)
        write('LEar2', e2); write('REar2', e2)
        write('LEar3', e3); write('REar3', e3)

        var aha = Math.sin(t / 1.75 * Math.PI * 2) * 0.72
                + Math.sin(t / 0.9 * Math.PI * 2) * 0.18
        write('Hat2pha', aha)
        write('Hat2phB', aha * 0.85)
        write('Hat2phC', aha * 0.65)
        write('Hat2phD', aha * 0.45)

        var nx = hx / HEAD_RANGE
        var ny = hy / HEAD_RANGE
        write('Hat_XA', nx * 0.45)
        write('Hat_YA', ny * 0.40)

        // 头发：按时间戳取 117ms 前（每层再外延 17ms）的头部姿态
        recordHead(nowMs, nx, ny)
        for (var i = 1; i <= 4; i++) {
          var k = 0.35 + i * 0.15
          var ref = sampleHead(nowMs - (HEAD_LAG_MS + (i - 1) * HEAD_LAYER_STEP_MS))
          write('FrontHairX' + i, Math.max(-0.8, Math.min(0.8, ref.x * k)))
          write('FrontHairY' + i, Math.max(-0.8, Math.min(0.8, ref.y * k * 0.6)))
        }

        write('ShoulderY', Math.sin(t / 4.2 * Math.PI * 2) * 5)
      }

      // ② 视线游移：按 dt 指数趋近，降帧也不会变慢
      if (nowMs > nextGazeAt) {
        gazeTarget = { x: rand(-0.8, 0.8), y: rand(-0.5, 0.5) }
        nextGazeAt = nowMs + rand(3000, 6000)
      }
      if (!poseActive) {
        var alpha = expAlpha(dt, GAZE_TAU_MS)
        gaze.x += (gazeTarget.x - gaze.x) * alpha
        gaze.y += (gazeTarget.y - gaze.y) * alpha
        write('ParamEyeBallX', gaze.x)
        write('ParamEyeBallY', gaze.y)
      }

      // ③ 偶尔换个轻表情。
      // 但三种情况要让位，否则会把正在演的东西打断：
      //   · 外部刚下发的表情（台词说到一半被待机换掉）
      //   · 正在说话（嘴还张着）
      var speaking = !!ctx.speaking
      var locked = nowMs < exprLockUntil || speaking
      if (!locked && nowMs > nextExprAt) {
        if (expr) {
          setExpression(DEFAULT_EXPR)
          expr = null
          nextExprAt = nowMs + rand(9000, 16000)
        } else {
          var name = IDLE_EXPRS[Math.floor(random() * IDLE_EXPRS.length)]
          setExpression(name)
          expr = name
          nextExprAt = nowMs + rand(3000, 5000)
        }
      }
    }

    return {
      tick: tick,
      /**
       * 外部下发了表情：锁住待机换表情一段时间。
       * 同时把 idle 自己的表情记录清掉——否则到期时它会去复位「默认体型」，
       * 把别人刚设的表情抹了。
       */
      holdExpression: function (nowMs, holdMs) {
        var ms = Number(holdMs)
        if (!Number.isFinite(ms) || ms < 0) ms = 0
        exprLockUntil = Math.max(exprLockUntil, nowMs + ms)
        nextExprAt = Math.max(nextExprAt, exprLockUntil + 4000)
        expr = null
      },
      exprLocked: function (nowMs) { return nowMs < exprLockUntil },
      enabled: function () { return enabled },
      setEnabled: function (v) { enabled = !!v },
      expression: function () { return expr },
      gaze: function () { return { x: gaze.x, y: gaze.y } },
      expressions: function () { return IDLE_EXPRS.slice() },
      headHistory: function () { return headHist.slice() },
      snapshot: function () {
        return {
          headHist: headHist.slice(), gaze: { x: gaze.x, y: gaze.y },
          gazeTarget: { x: gazeTarget.x, y: gazeTarget.y },
          nextGazeAt: nextGazeAt, nextExprAt: nextExprAt, expr: expr,
          exprLockUntil: exprLockUntil, enabled: enabled
        }
      },
      restore: function (s) {
        if (!s) return
        headHist = Array.isArray(s.headHist) ? s.headHist.slice() : []
        if (s.gaze) gaze = { x: Number(s.gaze.x) || 0, y: Number(s.gaze.y) || 0 }
        if (s.gazeTarget) gazeTarget = { x: Number(s.gazeTarget.x) || 0, y: Number(s.gazeTarget.y) || 0 }
        nextGazeAt = Number(s.nextGazeAt) || 0
        nextExprAt = Number(s.nextExprAt) || 0
        exprLockUntil = Number(s.exprLockUntil) || 0
        expr = s.expr || null
        if (s.enabled != null) enabled = !!s.enabled
      }
    }
  }

  return {
    createIdle: createIdle,
    expAlpha: expAlpha,
    GAZE_TAU_MS: GAZE_TAU_MS,
    HEAD_LAG_MS: HEAD_LAG_MS,
    HEAD_LAYER_STEP_MS: HEAD_LAYER_STEP_MS,
    IDLE_EXPRS: IDLE_EXPRS,
    DEFAULT_EXPR: DEFAULT_EXPR
  }
})
