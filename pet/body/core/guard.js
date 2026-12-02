/**
 * body/core/guard.js —— 控制口的来源校验
 *
 * 原实现是 ACAO: '*' 且不校验 Origin：任何网页都能 fetch 8791 去移窗口、隐藏、开链接。
 * 现在两道闸：
 *   ① Origin 必须是 file:// (null) 或本机回环
 *   ② 变更类端点必须带 X-Body-Action: 1
 *      —— 跨域带自定义头会触发预检，我们不回应预检，浏览器侧直接拦住
 *
 * 纯函数：不碰 http，便于离线测。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else { root.BodyCore = root.BodyCore || {}; root.BodyCore.guard = mod }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  var LOOPBACK_ORIGIN = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/

  var MUTATING = [
    '/voice', '/fit', '/modelpos', '/passthrough', '/ctrlsize',
    '/move', '/edit', '/show', '/hide', '/open', '/focusmodel', '/cfg'
  ]

  function isMutating(pathname) {
    return MUTATING.indexOf(pathname) !== -1
  }

  /** Origin 校验：无 Origin（本机脚本）或 file:// 或回环。 */
  function originOk(origin) {
    if (origin === undefined || origin === null || origin === '') return true
    if (origin === 'null' || origin === 'file://') return true
    return LOOPBACK_ORIGIN.test(origin)
  }

  /** 变更授权：既要自定义头，也要来源合法。 */
  function mutationOk(headers) {
    headers = headers || {}
    if (headers['x-body-action'] !== '1' && headers['X-Body-Action'] !== '1') return false
    return originOk(headers.origin !== undefined ? headers.origin : headers.Origin)
  }

  /** 允许回显的 ACAO 值；不该回显就返回 null。 */
  function allowOrigin(origin) {
    return originOk(origin) ? (origin || null) : null
  }

  return {
    MUTATING: MUTATING,
    isMutating: isMutating,
    originOk: originOk,
    mutationOk: mutationOk,
    allowOrigin: allowOrigin
  }
})
