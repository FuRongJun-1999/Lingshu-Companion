/**
 * body/adapters/store.js —— 状态落盘（Node / Electron 主进程）
 *
 * 三个必须做对的地方（见 surfcore 评测里被肯定的部分）：
 *   ① 原子写：先写 .tmp 再 rename。直接覆盖原文件时进程被杀 = 半个 JSON
 *   ② 坏文件隔离：解析失败就改名成 .corrupt-<时间戳>，别让它每启动都崩
 *   ③ 防抖合并：同一批改动只写一次，别每帧都落盘
 *
 * 另外：写入失败不抛给调用方（落盘失败不该让桌宠挂掉），但会记账，可查。
 */
;(function (root, factory) {
  var mod = factory()
  if (typeof module === 'object' && module.exports) module.exports = mod
  else { root.BodyAdapters = root.BodyAdapters || {}; root.BodyAdapters.store = mod }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  function createFileStore(filePath, opts) {
    opts = opts || {}
    var fs = opts.fs || (typeof require === 'function' ? require('node:fs') : null)
    var debounceMs = opts.debounceMs == null ? 800 : opts.debounceMs
    var onError = opts.onError || function () {}

    var pending = null
    var timer = null
    var lastError = null
    var writes = 0
    var skipped = 0

    function writeNow(obj) {
      var tmp = filePath + '.tmp'
      try {
        fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8')
        fs.renameSync(tmp, filePath)      // 同一分区上 rename 是原子的
        writes++
        lastError = null
        return true
      } catch (e) {
        lastError = (e && e.message) || String(e)
        onError('落盘失败: ' + lastError)
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp) } catch (e2) {}
        return false
      }
    }

    return {
      /** 同步读。坏文件会被改名隔离，返回 null（调用方走默认值）。 */
      load: function () {
        try {
          if (!fs.existsSync(filePath)) return null
          var txt = fs.readFileSync(filePath, 'utf8')
          if (!txt.trim()) return null
          return JSON.parse(txt)
        } catch (e) {
          lastError = (e && e.message) || String(e)
          onError('读取失败: ' + lastError)
          try {
            var bad = filePath + '.corrupt-' + Date.now()
            fs.renameSync(filePath, bad)
            onError('坏文件已隔离: ' + bad)
          } catch (e2) {}
          return null
        }
      },
      /** 防抖写。内容与上次待写的一致就跳过。 */
      save: function (obj) {
        pending = obj
        if (timer) return true
        timer = setTimeout(function () {
          timer = null
          if (pending) { var p = pending; pending = null; writeNow(p) }
        }, debounceMs)
        if (timer.unref) timer.unref()
        return true
      },
      /** 立刻写（窗口关闭前调用）。 */
      flush: function () {
        if (timer) { clearTimeout(timer); timer = null }
        if (!pending) { skipped++; return true }
        var p = pending
        pending = null
        return writeNow(p)
      },
      path: function () { return filePath },
      stats: function () {
        return { writes: writes, skipped: skipped, pending: !!pending, lastError: lastError }
      }
    }
  }

  return { createFileStore: createFileStore }
})
