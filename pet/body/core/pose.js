/**
 * body/core/pose.js —— 姿态注入
 *
 * Cubism 每帧 update 会把参数重置回默认，一次性 set 立刻被冲掉，
 * 所以必须维护「当前姿态表 + 到期时间」，每帧写回。
 *
 * 纯状态机：参数读写通过注入的 getParam，不认识 Live2D。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else { root.BodyCore = root.BodyCore || {}; root.BodyCore.pose = mod }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  var MIN_HOLD_MS = 300
  var DEFAULT_HOLD_MS = 900

  function createPose(opts) {
    opts = opts || {}
    var getParam = opts.getParam || function () { return 0 }
    var now = opts.now || function () { return Date.now() }

    var current = {}   // 参数名 -> 目标值
    var until = 0      // 保持到什么时候
    var restoreTo = {} // 到期后回到的值

    return {
      /**
       * 应用一组姿态。返回 false 表示没有可用参数。
       * 只记录「第一次碰到这个参数时」的原值，后续覆盖姿态不会污染还原值。
       */
      apply: function (params, holdMs) {
        var keys = Object.keys(params || {})
        if (!keys.length) return false
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i]
          if (!(k in restoreTo)) {
            var v = 0
            try { v = Number(getParam(k)) || 0 } catch (e) { v = 0 }
            restoreTo[k] = v
          }
          current[k] = Number(params[k])
        }
        until = now() + Math.max(MIN_HOLD_MS, holdMs || DEFAULT_HOLD_MS)
        return true
      },
      active: function () { return now() < until },
      /** 每帧调用：写回姿态，或到期后还原并清空。 */
      tick: function (setParam) {
        var t = now()
        var live = t < until
        var names = Object.keys(current)
        for (var i = 0; i < names.length; i++) {
          var k = names[i]
          try {
            if (live) {
              setParam(k, current[k])
            } else {
              setParam(k, restoreTo[k] || 0)
              delete current[k]
              delete restoreTo[k]
            }
          } catch (e) {}
        }
      },
      params: function () { return Object.assign({}, current) },
      clear: function () { current = {}; restoreTo = {}; until = 0 },
      snapshot: function () {
        return { current: Object.assign({}, current), until: until,
                 restoreTo: Object.assign({}, restoreTo) }
      },
      restore: function (s) {
        if (!s) return
        current = Object.assign({}, s.current || {})
        restoreTo = Object.assign({}, s.restoreTo || {})
        until = Number(s.until) || 0
      }
    }
  }

  return { createPose: createPose, MIN_HOLD_MS: MIN_HOLD_MS, DEFAULT_HOLD_MS: DEFAULT_HOLD_MS }
})
