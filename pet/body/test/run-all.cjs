#!/usr/bin/env node
/**
 * body/test/run-all.cjs —— 一次跑完全部身体库测试
 *
 * 用法：node body/test/run-all.cjs
 * 不需要 Electron / Live2D / DOM：核心模块是纯逻辑，直接喂假数据。
 */
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')

const dir = __dirname
const files = fs.readdirSync(dir)
  .filter((f) => f.endsWith('.test.cjs'))
  .sort()

let totalPass = 0
let failed = 0
const results = []

for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(dir, f)], { encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  const m = out.match(/全部通过: (\d+) 项/)
  const pass = m ? Number(m[1]) : 0
  const ok = r.status === 0
  if (ok) totalPass += pass
  else failed++
  results.push({ file: f, ok, pass, out: out.trim() })
}

console.log('')
console.log('═'.repeat(50))
for (const r of results) {
  const mark = r.ok ? '✓' : '✗'
  console.log(`  ${mark} ${r.file.padEnd(22)} ${r.ok ? r.pass + ' 项' : '失败'}`)
}
console.log('═'.repeat(50))
console.log(`  合计 ${totalPass} 项通过，${failed} 个文件失败`)

if (failed) {
  for (const r of results.filter((x) => !x.ok)) {
    console.log('')
    console.log('--- ' + r.file + ' ---')
    console.log(r.out)
  }
  process.exit(1)
}
process.exit(0)
