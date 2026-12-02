/**
 * body/core/state.js —— 状态的校验与合并（纯函数）
 *
 * 为什么需要这一层：落盘的数据可能来自旧版本、可能被手改坏、可能是写了一半的文件。
 * 直接 JSON.parse 完丢给业务代码 = 一个坏字段让整只模型错位。
 * 所以读进来先过一遍：认不出的键丢掉，超出范围的夹回区间，类型不对回默认。
 *
 * 不碰 fs、不碰 DOM：文件读写在 adapters/store.js。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else { root.BodyCore = root.BodyCore || {}; root.BodyCore.state = mod }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  var VERSION = 1

  // 每一项：默认值 + 取值范围 + 类型
  var CFG_SPEC = {
    zoom:  { def: 1.6,  min: 0.3, max: 5,    type: 'number' },
    viewY: { def: 0.62, min: 0,   max: 1,    type: 'number' },
    fps:   { def: 60,   min: 0,   max: 240,  type: 'number' },
    blink: { def: true,                       type: 'boolean' },
    idle:  { def: true,                       type: 'boolean' }
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)) }

  /** 只保留认识的键，逐项校正。返回新对象，不改入参。 */
  function sanitizeCfg(raw) {
    var out = {}
    if (!raw || typeof raw !== 'object') raw = {}
    for (var k in CFG_SPEC) {
      if (!Object.prototype.hasOwnProperty.call(CFG_SPEC, k)) continue
      var spec = CFG_SPEC[k]
      var v = raw[k]
      if (spec.type === 'number') {
        var n = Number(v)
        out[k] = Number.isFinite(n) ? clamp(n, spec.min, spec.max) : spec.def
      } else if (spec.type === 'boolean') {
        out[k] = typeof v === 'boolean' ? v : spec.def
      }
    }
    return out
  }

  function defaultCfg() { return sanitizeCfg({}) }

  /**
   * 解码磁盘内容。
   * 失败或版本不认识 → { ok:false, cfg: defaults, reason }
   * 永远返回可用的 cfg，调用方不需要再判空。
   */
  function decode(raw) {
    if (raw == null) return { ok: false, cfg: defaultCfg(), reason: '空' }
    var obj = raw
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw) } catch (e) {
        return { ok: false, cfg: defaultCfg(), reason: 'JSON 坏了' }
      }
    }
    if (!obj || typeof obj !== 'object') {
      return { ok: false, cfg: defaultCfg(), reason: '不是对象' }
    }
    if (obj.v !== VERSION) {
      // 旧版本：cfg 字段还在就尽量用；认不出就回默认
      var migrated = sanitizeCfg(obj.cfg)
      return { ok: false, cfg: migrated, reason: '版本 ' + obj.v + ' → ' + VERSION }
    }
    return { ok: true, cfg: sanitizeCfg(obj.cfg), body: obj.body || null, ts: obj.ts || 0 }
  }

  /** 编码成待写对象。 */
  function encode(cfg, body) {
    return {
      v: VERSION,
      ts: Date.now(),
      cfg: sanitizeCfg(cfg),
      body: body || null
    }
  }

  /**
   * 从查询参数里挑出显示配置。
   * 关键：**缺省的参数必须跳过**——Number(null) 是 0，
   * 直接转会把没传的 viewY/fps 写成 0，构图贴底、帧率无限制。
   */
  function pickCfg(params) {
    var out = {}
    var p = params || {}
    var nums = ['zoom', 'viewY', 'fps']
    for (var i = 0; i < nums.length; i++) {
      var k = nums[i]
      var raw = p[k]
      if (raw === null || raw === undefined) continue
      if (typeof raw === 'string' && raw.trim() === '') continue
      var n = Number(raw)
      if (Number.isFinite(n)) out[k] = n
    }
    var bools = ['blink', 'idle']
    for (var j = 0; j < bools.length; j++) {
      var b = p[bools[j]]
      if (b === '0' || b === '1' || b === 0 || b === 1 || b === 'true' || b === 'false') {
        out[bools[j]] = (b === '1' || b === 1 || b === 'true')
      }
    }
    return out
  }

  /** 两份 cfg 是否等价（避免无意义的重复落盘）。 */
  function sameCfg(a, b) {
    var x = sanitizeCfg(a), y = sanitizeCfg(b)
    var ka = Object.keys(x), kb = Object.keys(y)
    if (ka.length !== kb.length) return false
    for (var i = 0; i < ka.length; i++) {
      if (x[ka[i]] !== y[ka[i]]) return false
    }
    return true
  }

  return {
    VERSION: VERSION,
    CFG_SPEC: CFG_SPEC,
    sanitizeCfg: sanitizeCfg,
    defaultCfg: defaultCfg,
    decode: decode,
    encode: encode,
    pickCfg: pickCfg,
    sameCfg: sameCfg
  }
})
