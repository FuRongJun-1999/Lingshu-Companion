/**
 * body/adapters/live2d.js —— 把核心模块接到 Live2D 参数表
 *
 * 核心模块只认 setParam(name, value)，不认识 Cubism。
 * 这一层负责：非法值拦截、参数不存在时的静默降级、首次失败只报一次。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else {
    root.BodyAdapters = root.BodyAdapters || {}
    root.BodyAdapters.live2d = mod
    // 同时暴露直接名：model.js 里写的是 createLive2dSink(...)，
    // 和 index.js 暴露 createBody 的约定保持一致
    root.createLive2dSink = mod.createLive2dSink
    root.discoverExpressions = mod.discoverExpressions
    root.discoverMotions = mod.discoverMotions
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  function createLive2dSink(coreModel, opts) {
    opts = opts || {}
    var onError = opts.onError || function () {}
    var warned = {}

    return {
      setParam: function (name, value) {
        var n = Number(value)
        // NaN 写进参数表会让整只模型消失，宁可不写
        if (!Number.isFinite(n)) return false
        try {
          coreModel.setParameterValueById(name, n)
          return true
        } catch (e) {
          if (!warned[name]) {
            warned[name] = true
            onError('参数不可写: ' + name + ' (' + (e && e.message) + ')')
          }
          return false
        }
      },
      getParam: function (name) {
        try {
          var v = Number(coreModel.getParameterValueById(name))
          return Number.isFinite(v) ? v : 0
        } catch (e) {
          return 0
        }
      },
      hasParam: function (name) {
        try {
          var v = coreModel.getParameterValueById(name)
          return Number.isFinite(Number(v))
        } catch (e) {
          return false
        }
      },
      resetWarnings: function () { warned = {} }
    }
  }

  /**
   * 从模型里读出表情名列表。
   * Cubism4 的 expressionManager.definitions 每项可能是 {Name} 也可能是 {name}，
   * 两种都兜住；读不到就返回空数组，不抛。
   */
  function discoverExpressions(live2dModel) {
    try {
      var mm = live2dModel.internalModel.motionManager
      var defs = (mm.expressionManager && mm.expressionManager.definitions) || []
      var out = []
      for (var i = 0; i < defs.length; i++) {
        var d = defs[i] || {}
        var n = d.Name || d.name
        if (n) out.push(String(n))
      }
      return out
    } catch (e) {
      return []
    }
  }

  /**
   * 从模型里读出动作列表，按「组|序号」展开。
   * 控制窗口按 value 回传，播放时再拆开。
   */
  function discoverMotions(live2dModel) {
    var out = []
    try {
      var mm = live2dModel.internalModel.motionManager
      var defs = mm.definitions || {}
      var groups = Object.keys(defs)
      for (var i = 0; i < groups.length; i++) {
        var g = groups[i]
        var arr = defs[g] || []
        for (var j = 0; j < arr.length; j++) {
          out.push({ value: g + '|' + j, label: g + ' #' + j })
        }
      }
    } catch (e) {}
    return out
  }

  return {
    createLive2dSink: createLive2dSink,
    discoverExpressions: discoverExpressions,
    discoverMotions: discoverMotions
  }
})
