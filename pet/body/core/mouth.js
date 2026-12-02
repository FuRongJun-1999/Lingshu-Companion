/**
 * body/core/mouth.js —— 口型平滑（帧率无关）
 *
 * 桥推送 0-100，模型参数 0-1。目标值与平滑值分开：
 * 直接赋值会让嘴一帧跳到位，看起来是抽搐而不是说话。
 *
 * **按时间常数平滑，不按帧数**：
 * 原来是「每帧 ×0.55 / ×0.12」，只在 60fps 下对。降帧到 8fps 时
 * 同样的一次张开要 8 帧 = 1 秒，嘴变慢动作。改成指数平滑：
 *
 *   alpha = 1 - exp(-dt / tau)
 *
 * 这样不管多少帧率，同样经过多少毫秒，走完的比例一致。
 * tau 取值换算自原来的每帧系数（60fps 下 dt=16.67ms）：
 *   0.55 → tau = -16.67/ln(1-0.55) ≈ 21ms
 *   0.12 → tau = -16.67/ln(1-0.12) ≈ 130ms
 *
 * 纯状态机：不读时钟，dt 由外部按帧传入。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else { root.BodyCore = root.BodyCore || {}; root.BodyCore.mouth = mod }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  var OPEN_TAU_MS = 21      // 张开跟手
  var CLOSE_TAU_MS = 130    // 闭合柔和
  var NOMINAL_FRAME_MS = 1000 / 60
  var EPS = 0.01

  /** 指数平滑系数：经过 dt 毫秒、时间常数 tau，走完的比例。 */
  function expAlpha(dtMs, tauMs) {
    if (!(dtMs > 0) || !(tauMs > 0)) return 0
    return 1 - Math.exp(-dtMs / tauMs)
  }

  function createMouth(opts) {
    opts = opts || {}
    var openTau = opts.openTauMs == null ? OPEN_TAU_MS : opts.openTauMs
    var closeTau = opts.closeTauMs == null ? CLOSE_TAU_MS : opts.closeTauMs
    var target = 0
    var smooth = 0

    return {
      /** 桥给 0-100；非法输入直接忽略，不把 NaN 写进参数。 */
      set: function (v) {
        var n = Number(v)
        if (!Number.isFinite(n)) return
        target = Math.max(0, Math.min(1, n / 100))
      },
      /**
       * 每帧调用一次，dtMs = 距上一帧的毫秒数。
       * 传 0 或负数视为没有经过时间（不推进）；缺省按 60fps 一帧算。
       */
      tick: function (dtMs) {
        var dt = Number(dtMs)
        if (!Number.isFinite(dt) || dt < 0) dt = NOMINAL_FRAME_MS
        var tau = target > smooth ? openTau : closeTau
        smooth += (target - smooth) * expAlpha(dt, tau)
        // 收尾：目标与当前都接近 0 时直接归零，避免浮点残留微张
        if (target < EPS && smooth < EPS) smooth = 0
        return smooth
      },
      value: function () { return smooth },
      target: function () { return target },
      reset: function () { target = 0; smooth = 0 },
      snapshot: function () { return { target: target, smooth: smooth } },
      restore: function (s) {
        if (!s) return
        target = Math.max(0, Math.min(1, Number(s.target) || 0))
        smooth = Math.max(0, Math.min(1, Number(s.smooth) || 0))
      }
    }
  }

  return {
    createMouth: createMouth,
    expAlpha: expAlpha,
    OPEN_TAU_MS: OPEN_TAU_MS,
    CLOSE_TAU_MS: CLOSE_TAU_MS
  }
})
