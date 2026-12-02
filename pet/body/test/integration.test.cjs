/**
 * body/test/integration.test.cjs —— 接线检查
 *
 * 单元测试证明"库本身对"，这个文件证明"库确实被接上了"：
 * 页面加载顺序、相对路径是否存在、旧实现有没有残留、主进程有没有用守卫。
 * 这些错误只在启动时才暴露，所以放在离线测试里挡。
 */
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..', '..')
const RENDERER = path.join(ROOT, 'renderer')

let pass = 0, fail = 0
const fails = []
function ok(name, cond, detail) {
  if (cond) { pass++; return }
  fail++
  fails.push(name + (detail ? ' — ' + detail : ''))
}

// ── model.html 加载顺序 ──
const html = fs.readFileSync(path.join(RENDERER, 'model.html'), 'utf8')
const order = ['core/mouth.js', 'core/pose.js', 'core/idle.js', 'index.js', 'model.js']
let last = -1
let ordered = true
for (const f of order) {
  const i = html.indexOf(f)
  if (i < 0 || i < last) { ordered = false; break }
  last = i
}
ok('model.html 按 core→index→model 顺序加载', ordered)

// 路径真实存在（相对 renderer/）
for (const rel of ['../body/core/mouth.js', '../body/core/pose.js',
  '../body/core/idle.js', '../body/adapters/live2d.js', '../body/index.js']) {
  const p = path.resolve(RENDERER, rel)
  ok('脚本存在: ' + rel, fs.existsSync(p))
}


// ── model.js 真的用了库 ──
const modelJs = fs.readFileSync(path.join(RENDERER, 'model.js'), 'utf8')

// model.js 用到的全局符号，页面必须都加载了对应脚本
// （漏一个就是启动时 createLive2dSink is not defined 这类错）
const GLOBALS = {
  createBody: '../body/index.js',
  createLive2dSink: '../body/adapters/live2d.js',
}
for (const [sym, src] of Object.entries(GLOBALS)) {
  if (!modelJs.includes(sym + '(')) continue
  ok('全局 ' + sym + ' 的脚本已加载', html.includes(src),
    'model.js 用了 ' + sym + ' 但页面没加载 ' + src)
}
ok('model.js 调 createBody', modelJs.includes('createBody('))
ok('model.js 调 createLive2dSink', modelJs.includes('createLive2dSink('))
ok('model.js 每帧调 body.tick', /body\s*&&\s*body\.tick\(\)/.test(modelJs))

// 旧实现不该残留（否则两边都在写参数，会打架）
for (const dead of ['pumpPose(', 'pumpMouth(', 'idleTick(', 'idleActivity.',
  'poseCurrent', 'mouthSmooth']) {
  ok('旧实现已移除: ' + dead.replace(/\(|\./g, ''), !modelJs.includes(dead))
}

// ── 主进程用了守卫 ──
const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8')
ok('main.js 引用 guard 模块', mainJs.includes("body/core/guard.js"))
ok('main.js 不再 ACAO 通配', !mainJs.includes("'access-control-allow-origin': '*'"))
ok('main.js 拦截未授权变更', mainJs.includes('MUTATING.has'))
ok('变更路由拒绝 GET', /MUTATING\.has\(url\.pathname\) && !guard\.mutationMethodOk\(req\.method\)/.test(mainJs))

// ── 前端带上了自定义头 ──
const ctrlJs = fs.readFileSync(path.join(RENDERER, 'control.js'), 'utf8')
ok('control.js 定义了 X-Body-Action', ctrlJs.includes("'X-Body-Action'"))
const fetchCount = (ctrlJs.match(/fetch\(/g) || []).length
const hdrCount = (ctrlJs.match(/headers:\s*HDR/g) || []).length
ok('control.js 所有端点调用都带 header', hdrCount >= fetchCount - 1,
  'fetch=' + fetchCount + ' hdr=' + hdrCount)
ok('控制面板 mutation fetch 使用 POST', /method: 'POST'/.test(ctrlJs))
ok('预检限定当前桌宠 UI 精确 Origin', /UI_ORIGIN = new URL\(PAGE_BASE\)\.origin/.test(mainJs))
ok('预检通过纯函数限定 X-Body-Action', mainJs.includes('guard.preflightOk'))
ok('预检响应允许来源头', mainJs.includes("'access-control-allow-headers': 'X-Body-Action'"))

// ── 状态落盘接线 ──
ok('main.js 用了 store', mainJs.includes("body/adapters/store.js"))
ok('main.js 用了 state 校验', mainJs.includes("body/core/state.js"))
ok('main.js 注册 saveState', mainJs.includes("'pet:saveState'"))
ok('main.js 注册 loadState', mainJs.includes("'pet:loadState'"))
ok('main.js 退出前 flush', /bodyStore\.flush\(\)/.test(mainJs))

const preloadJs = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8')
ok('preload 暴露 saveState', preloadJs.includes("'pet:saveState'"))
ok('preload 暴露 loadState', preloadJs.includes("'pet:loadState'"))
ok('preload 只通过 IPC 读取模型配置', preloadJs.includes("'pet:loadModelConfig'"))
ok('8791 语音开关转发到 8792 的 ASR 入口', mainJs.includes('forwardVoice') && mainJs.includes("port: 8792"))
ok('main 注册模型配置白名单 IPC', /pet:loadModelConfig[\s\S]{0,220}normalizeModelConfig/.test(mainJs))
ok('model.js 不再硬编码完整模型 URL', !/const MODEL_URL = 'http/.test(modelJs))
ok('model.js 从本地 profile 读取隐藏部件', modelJs.includes('HIDDEN_PARTS = profile'))
ok('model.js 通过 since 游标批量消费 bridge 命令', modelJs.includes('/cmds?since=') && /for \(const cmd of \(/.test(modelJs))
ok('model.js 在队列 gap 后从最早保留序号续读', /batch\.oldest - 1/.test(modelJs))
ok('model.js 按本地时钟消费口型包络批次', modelJs.includes('applyMouthPlan') && modelJs.includes('tickMouthPlan'))
ok('model.js 口型播放期间不降帧', /if \(mouthPlan\) \{ setFps\(FPS_ACTIVE\); return \}/.test(modelJs))

ok('model.js 启动时恢复状态', /await restoreState\(\)/.test(modelJs))
ok('model.js cfg 变更时落盘', (modelJs.match(/saveState\(\)/g) || []).length >= 2,
  'saveState 调用次数 ' + (modelJs.match(/saveState\(\)/g) || []).length)

// 落盘不做在渲染进程：渲染进程无 fs，必须走主进程
ok('渲染进程没直接写文件', !/require\(['"]node:fs/.test(modelJs))

// ── 同源静态服务接线 ──
ok('存在 static-server.js', fs.existsSync(path.join(ROOT, 'static-server.js')))
ok('main.js 引入 static-server', mainJs.includes("require('./static-server.js')"))
ok('相对资源目录按 Electron app 根目录解析', /path\.resolve\(__dirname, cfg\.assetDir\)/.test(mainJs))
ok('环境变量资源目录规范化为绝对路径', /path\.resolve\(__dirname, process\.env\.PET_ASSET_DIR\)/.test(mainJs))
ok('桌宠有非敏感本地配置模板', fs.existsSync(path.join(ROOT, 'config.local.example.json')))
ok('配置模板声明模型路径 profile', fs.readFileSync(path.join(ROOT, 'config.local.example.json'), 'utf8').includes('modelPath'))
ok('main.js 起服务后再建窗口', /await startStatic\(\)[\s\S]{0,120}createModelWindow\(\)/.test(mainJs))
ok('静态服务仅尝试预设 loopback 端口', /staticSrv\.start\(\[8770, 8776, 8777, 8778\]\)/.test(mainJs))
ok('启动失败主动退出', /安全启动失败[\s\S]{0,80}app\.quit\(\)/.test(mainJs))
ok('main.js 用 loadPage 统一加载', mainJs.includes('function loadPage('))
// 去掉行注释再判断，否则会匹配到解释「为什么原来必须 false」的说明文字
const stripLineComments = (s) => s.split('\n')
  .filter((l) => !/^\s*\/\//.test(l))
  .map((l) => l.replace(/\s\/\/.*$/, ''))
  .join('\n')
const mainCode = stripLineComments(mainJs)
ok('main.js 代码里不再有 webSecurity:false', !/webSecurity:\s*false/.test(mainCode),
  (mainCode.match(/webSecurity:\s*false/) || [''])[0])
ok('两个窗口始终启用 webSecurity', (mainJs.match(/webSecurity:\s*true/g) || []).length === 2)
ok('退出时关闭静态服务', /staticSrv\.close\(\)/.test(mainJs))

// 静态服务失败必须闭锁，不能退回 webSecurity:false 的 file://
ok('移除 file:// 页面回退', !mainJs.includes('win.loadFile('))
ok('缺少静态服务时显式失败', mainJs.includes('拒绝加载桌宠页面'))
ok('静态服务启动失败不降级安全配置', mainJs.includes('拒绝降低 Electron webSecurity'))

// 页面要有 CSP
const modelHtml = fs.readFileSync(path.join(RENDERER, 'model.html'), 'utf8')
const ctrlHtml = fs.readFileSync(path.join(RENDERER, 'control.html'), 'utf8')
ok('model.html 有 CSP', modelHtml.includes('Content-Security-Policy'))
ok('control.html 有 CSP', ctrlHtml.includes('Content-Security-Policy'))
ok('model CSP 含 unsafe-eval（pixi 需要）', /script-src[^;]*'unsafe-eval'/.test(modelHtml))
ok('模型运行库使用同源相对路径', modelHtml.includes('src="/lib/pixi.min.js"') && modelHtml.includes('src="/lib/live2dcubismcore.min.js"') && modelHtml.includes('src="/lib/cubism4.min.js"'))
// 只看 CSP 那个 meta 的实际 content，别把注释文字也算进去
const cspContent = (html) => {
  const m = html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/)
  return m ? m[1] : ''
}
ok('model CSP 不开放任意 loopback 端口', !cspContent(modelHtml).includes('127.0.0.1:*'))
ok('control CSP 不开放任意 loopback 端口', !cspContent(ctrlHtml).includes('127.0.0.1:*'))
ok('model CSP 只允许桥回环连接', cspContent(modelHtml).includes("connect-src 'self' http://127.0.0.1:8789"))
ok('model CSP 里不含无效指令 frame-ancestors',
  !cspContent(modelHtml).includes('frame-ancestors'), cspContent(modelHtml).slice(0, 80))
ok('control CSP 里不含无效指令 frame-ancestors',
  !cspContent(ctrlHtml).includes('frame-ancestors'))

// ── 包配置 ──
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
ok('package.json 有 test 脚本', !!(pkg.scripts && pkg.scripts.test))
ok('package.json 声明 electron', !!(pkg.devDependencies && pkg.devDependencies.electron))

console.log('')
if (fail === 0) {
  console.log('全部通过: ' + pass + ' 项')
  process.exit(0)
} else {
  console.log('通过 ' + pass + '，失败 ' + fail)
  fails.forEach((f) => console.log('  ✗ ' + f))
  process.exit(1)
}
