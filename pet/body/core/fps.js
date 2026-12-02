/**
 * body/core/fps.js —— 帧率策略
 *
 * 实测结论（见 docs/pitfalls.md）：Electron 的 document.visibilityState
 * 对「被别的窗口遮挡」不敏感（遮挡时仍是 visible），只有最小化/隐藏才变 hidden。
 * 所以降帧依据是 focus / hidden / 空闲时长，不是 visibilitychange 单独判断遮挡。
 *
 * 纯决策：不直接改 ticker，通过注入的 applyFps 下发。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else { root.BodyCore = root.BodyCore || {}; root.BodyCore.fps = mod }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  var ACTIVE = 60
  var BLUR = 20
  var IDLE = 8
  var IDLE_AFTER_MS = 30000

  function createFps(opts) {
    opts = opts || {}
    var apply = opts.applyFps || function () {}
    var now = opts.now || function () { return Date.now() }
    var cfg = {
      active: opts.active == null ? ACTIVE : opts.active,
      blur: opts.blur == null ? BLUR : opts.blur,
      idle: opts.idle == null ? IDLE : opts.idle,
      idleAfterMs: opts.idleAfterMs == null ? IDLE_AFTER_MS : opts.idleAfterMs
    }
    var cur = cfg.active
    var lastAct = now()

    function set(n) {
      // 不能只比较 cur：外部可能改过 ticker.maxFPS（调试/配置重设），
      // 那样 cur 相同就永远修不回来。两边都对齐才算无事可做。
      if (cur === n) { apply(n); return }
      cur = n
      apply(n)
    }

    return {
      /** 有交互：复位空闲计时并回到满帧 */
      touch: function () { lastAct = now(); set(cfg.active) },
      onFocus: function () { lastAct = now(); set(cfg.active) },
      onBlur: function () { set(cfg.blur) },
      /** 定时巡查：失焦且久未交互就降帧 */
      pollIdle: function (focused) {
        if (focused) return cur
        var idle = now() - lastAct
        set(idle > cfg.idleAfterMs ? cfg.idle : cfg.blur)
        return cur
      },
      current: function () { return cur },
      cfg: function () { return Object.assign({}, cfg) }
    }
  }

  return {
    createFps: createFps,
    ACTIVE: ACTIVE, BLUR: BLUR, IDLE: IDLE, IDLE_AFTER_MS: IDLE_AFTER_MS
  }
})
