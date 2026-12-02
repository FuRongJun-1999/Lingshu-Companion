// main.js · 桌宠显示端（双窗口）
//
// 功能名：模型窗口 + 控制窗口分离
// 生效条件：Electron 运行时；模型服务 8770 可达
// 子功能：
//   - modelWin：透明置顶，只渲染 Live2D，大小可调、位置可拖
//   - ctrlWin：小控制窗口，齿轮 + 面板，位置独立
//   - 两个窗口各自记住位置；控制窗口通过 8791 端点改模型窗口大小
//   - F8 切换模型窗口穿透；F9 隐藏两者
// 执行：electron .
// 验证方式：/state 返回两窗口信息；调 /fit 只改 model 窗口尺寸
// 不适用条件：
//   - Windows 上 setIgnoreMouseEvents(forward) 收不到 mousemove，穿透只能手动
//   - 控制窗口不穿透（要能点），因此它覆盖处仍会挡下层

const { app, BrowserWindow, ipcMain, globalShortcut, screen, shell } = require('electron')
const path = require('node:path')
const fs = require('node:fs')

const LOG_PATH = path.join(__dirname, '_main.log')
function log(...args) {
  const line = new Date().toISOString().slice(11, 19) + '  ' +
    args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
  try {
    const st = fs.statSync(LOG_PATH)
    if (st.size > 2 * 1024 * 1024) fs.writeFileSync(LOG_PATH, '')
  } catch {}
  try { fs.appendFileSync(LOG_PATH, line + '\n') } catch {}
}

const BOUNDS_MODEL = path.join(__dirname, '_bounds_model.json')
const BOUNDS_CTRL = path.join(__dirname, '_bounds_ctrl.json')

// 偏好状态单独一个文件，和 _bounds_*.json 分开：
// 那个是窗口几何（几何丢了只是位置不对），这个是用户调过的缩放/构图/帧率。
const STATE_PATH = path.join(__dirname, '_pet_state.json')
const bodyStore = require('./body/adapters/store.js').createFileStore(STATE_PATH, {
  debounceMs: 1200,
  onError: (m) => log('[state]', m),
})
const stateCodec = require('./body/core/state.js')
const modelConfig = require('./model-config.js')

// ── 静态服务：让页面与 Live2D 资源同源 ──
// 原来 model.html 用 file:// 加载，纹理来自 http://127.0.0.1:8770，属跨源。
// 页面与模型资源必须由同源 loopback 静态服务提供；不再以关闭 webSecurity 的 file:// 兜底启动。
const { createStaticServer } = require('./static-server.js')
let PAGE_BASE = ''
let UI_ORIGIN = ''
let staticSrv = null

function resolveAssetDir() {
  if (process.env.PET_ASSET_DIR) return path.resolve(__dirname, process.env.PET_ASSET_DIR)
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.local.json'), 'utf8'))
    if (cfg && cfg.assetDir) return path.resolve(__dirname, cfg.assetDir)
  } catch {}
  return path.join(__dirname, 'assets', 'live2d')
}

async function startStatic() {
  const assetDir = resolveAssetDir()
  if (!fs.existsSync(assetDir)) {
    throw new Error('Live2D 资源目录不存在，拒绝以 file:// 弱安全模式启动: ' + assetDir)
  }
  let localConfig = {}
  try { localConfig = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.local.json'), 'utf8')) } catch {}
  const checked = modelConfig.validateAssetLayout(assetDir, localConfig && localConfig.model, fs.existsSync)
  if (!checked.ok) {
    throw new Error('Live2D 资源缺失，启动已中止: ' + checked.missing.join(', '))
  }
  staticSrv = createStaticServer({
    log,
    mounts: [
      { prefix: '/pet', root: __dirname },   // renderer + body
      { prefix: '/', root: assetDir },       // lib + model
    ],
  })
  try {
    const info = await staticSrv.start([8770, 8776, 8777, 8778])
    PAGE_BASE = info.base
    UI_ORIGIN = new URL(PAGE_BASE).origin
    log('[static] 同源页面:', PAGE_BASE, ' 资源根:', assetDir)
  } catch (e) {
    if (staticSrv) {
      try { await staticSrv.close() } catch {}
    }
    staticSrv = null
    throw new Error('同源静态服务启动失败，拒绝降低 Electron webSecurity: ' + e.message)
  }
}

function loadPage(win, rel) {
  if (!PAGE_BASE) throw new Error('安全静态服务尚未就绪，拒绝加载桌宠页面')
  win.loadURL(PAGE_BASE + rel)
}

function loadBounds(file, fallback) {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (b && Number.isFinite(b.width) && b.width > 50) return b
  } catch {}
  return fallback
}
function saveBounds(file, win) {
  try { fs.writeFileSync(file, JSON.stringify(win.getBounds())) } catch {}
}

let modelWin = null
let ctrlWin = null

/** 把矩形夹回主显示器工作区内，避免窗口跑到屏幕外（屏幕捕获会拍不到）。 */
function clampToScreen(b) {
  // 尺寸不设上限——直播常把窗口放大做上半身特写。
  // 只保证窗口左上角不跑到屏幕外，避免整块看不见。
  const wa = screen.getPrimaryDisplay().workArea
  const w = Math.max(120, Math.round(b.width))
  const h = Math.max(120, Math.round(b.height))
  return {
    x: Math.max(wa.x, Math.min(b.x, wa.x + wa.width - 80)),
    y: Math.max(wa.y, Math.min(b.y, wa.y + wa.height - 80)),
    width: w,
    height: h,
  }
}

function createModelWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize
  // 默认放在屏幕最右侧的窄条（浏览器通常是最大化的，右侧剩 300~400px）
  const saved = loadBounds(BOUNDS_MODEL, {
    x: Math.max(0, width - 390), y: 10,
    width: 380, height: Math.min(1040, height - 30),
  })

  modelWin = new BrowserWindow({
    ...clampToScreen(saved),
    transparent: true,
    frame: false,
    alwaysOnTop: false,        // 模型不占顶层：被其他窗口盖住可以接受，但绝不能压住齿轮
    hasShadow: false,
    resizable: false,          // 大小由控制窗口滑块决定
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
    },
  })
  loadPage(modelWin, '/pet/renderer/model.html')

  modelWin.on('moved', () => saveBounds(BOUNDS_MODEL, modelWin))
  modelWin.webContents.on('console-message', (event, ...rest) => {
    const msg = (event && event.message) || rest[1] || rest[0] || ''
    log('[model]', String(msg).slice(0, 300))
  })
  log('modelWin created', modelWin.getBounds())
}

function createControlWindow() {
  const { width: sw } = screen.getPrimaryDisplay().workAreaSize
  const saved = loadBounds(BOUNDS_CTRL, {
    x: Math.round(sw * 0.60) - 268, y: Math.round(screen.getPrimaryDisplay().workAreaSize.height * 0.12),
    width: 256, height: 470,
  })

  ctrlWin = new BrowserWindow({
    ...saved,
    transparent: true,
    frame: false,
    alwaysOnTop: true,         // 齿轮必须始终可用：控制窗口置顶
    hasShadow: false,
    resizable: true,
    skipTaskbar: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
    },
  })
  loadPage(ctrlWin, '/pet/renderer/control.html')

  ctrlWin.on('moved', () => saveBounds(BOUNDS_CTRL, ctrlWin))
  ctrlWin.on('resized', () => saveBounds(BOUNDS_CTRL, ctrlWin))
  ctrlWin.webContents.on('console-message', (event, ...rest) => {
    const msg = (event && event.message) || rest[1] || rest[0] || ''
    log('[ctrl]', String(msg).slice(0, 300))
  })
  // 齿轮必须在任何应用之上：模型窗口可以被盖住，控制窗口不行
  // 齿轮必须永远在模型窗口之上，否则一旦同屏就点不到
  ctrlWin.setAlwaysOnTop(true, 'screen-saver')
  ctrlWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  ctrlWin.once('ready-to-show', () => {
    try { ctrlWin.moveTop() } catch {}
  })

  log('ctrlWin created', ctrlWin.getBounds())
}

// ── 控制端点（控制窗口用；也便于外部脚本）──
function startControlServer() {
  const http = require('node:http')

  // 8791 只授权桌宠自带静态页面；其它 loopback 站点不能借 CORS 控制窗口。
  // 原生本机脚本可无 Origin 请求，但变更仍需显式 X-Body-Action。
  const guard = require('./body/core/guard.js')
  const MUTATING = new Set(guard.MUTATING)
  const originOk = (req) => !req.headers.origin || req.headers.origin === UI_ORIGIN
  const mutationOk = (req) => originOk(req) && guard.mutationOk(req.headers)

  // 8792 侧的 ASR 入口：桌宠只做转发，不在 8791 复制一套语音实现。
  function forwardVoice(done) {
    const payload = Buffer.from('{}')
    const upstream = http.request({
      host: '127.0.0.1', port: 8792, path: '/api/voice', method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': payload.length,
        origin: 'http://127.0.0.1:8792',
      },
      timeout: 120000,
    }, (r) => {
      const chunks = []
      r.on('data', (c) => chunks.push(c))
      r.on('end', () => {
        let out = null
        try { out = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
        if (!out || typeof out !== 'object') return done({ ok: false, voice: false, error: '8792 返回非 JSON' }, 502)
        if (out.ok === false) return done({ ok: false, voice: false, error: out.error || '语音识别失败' })
        return done({ ok: true, voice: true, text: typeof out.text === 'string' ? out.text : '' })
      })
    })
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')))
    upstream.on('error', (e) => done({ ok: false, voice: false, error: '8792 不可达: ' + String(e.message).slice(0, 60) }, 502))
    upstream.end(payload)
  }

  const srv = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const json = (o, code = 200) => {
      const headers = { 'content-type': 'application/json' }
      // 只向桌宠自带 UI 回显精确来源，绝不接受任意 loopback Origin。
      const o0 = req.headers.origin
      if (o0 === UI_ORIGIN) {
        headers['access-control-allow-origin'] = UI_ORIGIN
        headers.vary = 'Origin'
      }
      res.writeHead(code, headers)
      res.end(JSON.stringify(o))
    }
    if (req.method === 'OPTIONS') {
      const requestedMethod = String(req.headers['access-control-request-method'] || '').toUpperCase()
      const requestedHeaders = String(req.headers['access-control-request-headers'] || '')
        .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
      if (!guard.preflightOk(req.headers.origin, url.pathname, requestedMethod,
                            requestedHeaders, UI_ORIGIN)) {
        return json({ ok: false, error: 'preflight rejected' }, 403)
      }
      res.writeHead(204, {
        'access-control-allow-origin': UI_ORIGIN,
        'access-control-allow-methods': requestedMethod,
        'access-control-allow-headers': 'X-Body-Action',
        'access-control-max-age': '300',
        'vary': 'Origin',
      })
      return res.end()
    }
    if (req.headers.origin && !originOk(req)) {
      return json({ ok: false, error: 'origin rejected' }, 403)
    }
    if (MUTATING.has(url.pathname) && !guard.mutationMethodOk(req.method)) {
      res.setHeader('allow', 'POST')
      return json({ ok: false, error: 'POST required for mutations' }, 405)
    }
    if (MUTATING.has(url.pathname) && !mutationOk(req)) {
      log('[http] 拒绝未授权变更:', url.pathname, 'origin=', req.headers.origin || '(none)')
      return json({ ok: false, error: 'forbidden' }, 403)
    }
      if (url.pathname === '/voice') {
        // 语音入口统一到 8792（viewer.py 按 providers.py 配置选模型/设备/语言）。
        // 控制窗在桌宠静态源上，直连 8792 会被同源校验拒绝，所以由主进程代转一次。
        const on = url.searchParams.get('on') === '1'
        if (!on) return json({ ok: true, voice: false })
        return forwardVoice(json)
      }
    if (url.pathname === '/state') {
      return json({
        model: modelWin ? modelWin.getBounds() : null,
        ctrl: ctrlWin ? ctrlWin.getBounds() : null,
        passthrough: modelWin ? !!modelWin.__passthrough : false,
        ctrlVisible: ctrlWin ? ctrlWin.isVisible() : false,
        ctrlOnTop: ctrlWin ? ctrlWin.isAlwaysOnTop() : false,
      })
    }
    if (url.pathname === '/fit' && modelWin) {
      const w = Math.max(120, Number(url.searchParams.get('w') || 0))
      const h = Math.max(120, Number(url.searchParams.get('h') || 0))
      if (!w || !h) return json({ ok: false })
      const b = modelWin.getBounds()
      const cx = b.x + Math.round(b.width / 2)
      const cy = b.y + Math.round(b.height / 2)
      const nb = clampToScreen({ x: cx - Math.round(w / 2), y: cy - Math.round(h / 2), width: w, height: h })
      modelWin.setBounds(nb)
      saveBounds(BOUNDS_MODEL, modelWin)
      log('[http] fit model ->', w, 'x', h)
      return json({ ok: true, bounds: modelWin.getBounds() })
    }
    if (url.pathname === '/modelpos' && modelWin && ctrlWin) {
      // 让模型窗口对齐到控制窗口右侧
      const c = ctrlWin.getBounds()
      modelWin.setBounds({ x: c.x + c.width, y: c.y, width: modelWin.getBounds().width, height: modelWin.getBounds().height })
      saveBounds(BOUNDS_MODEL, modelWin)
      return json({ ok: true, bounds: modelWin.getBounds() })
    }
    if (url.pathname === '/passthrough' && modelWin) {
      const on = url.searchParams.get('on') === '1'
      modelWin.__passthrough = on
      modelWin.setIgnoreMouseEvents(on, { forward: true })
      log('[http] model passthrough ->', on ? 'on' : 'off')
      return json({ ok: true, passthrough: on })
    }
    if (url.pathname === '/ctrlsize' && ctrlWin) {
      const w = Math.max(44, Number(url.searchParams.get('w') || 256))
      const h = Math.max(44, Number(url.searchParams.get('h') || 470))
      const b = ctrlWin.getBounds()
      ctrlWin.setBounds({ x: b.x, y: b.y, width: w, height: h })
      saveBounds(BOUNDS_CTRL, ctrlWin)
      return json({ ok: true, bounds: ctrlWin.getBounds() })
    }
    if (url.pathname === '/move' && modelWin) {
      const x = Number(url.searchParams.get('x'))
      const y = Number(url.searchParams.get('y'))
      if (!Number.isFinite(x) || !Number.isFinite(y)) return json({ ok: false })
      const b = modelWin.getBounds()
      const nb = clampToScreen({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height })
      modelWin.setBounds(nb)
      saveBounds(BOUNDS_MODEL, modelWin)
      return json({ ok: true, bounds: modelWin.getBounds() })
    }
    if (url.pathname === '/cfg' && modelWin) {
      // 转发一组显示配置给模型窗口（缩放/构图/帧率/表情开关）。
      // 只透传认得出来的数值字段，别把任意东西塞进渲染进程。
      // 用 state.pickCfg 而不是就地 Number()：缺省参数 Number(null) 会变 0，
      // 那样没传 viewY/fps 时会被写成 0（构图贴底、帧率无限制）
      const cfg = stateCodec.pickCfg({
        zoom: url.searchParams.get('zoom'),
        viewY: url.searchParams.get('viewY'),
        fps: url.searchParams.get('fps'),
        blink: url.searchParams.get('blink'),
        idle: url.searchParams.get('idle'),
      })
      if (!Object.keys(cfg).length) return json({ ok: false, error: '没有可识别的字段' })
      modelWin.webContents.send('relay', { kind: 'cfg', data: cfg })
      log('[http] cfg ->', JSON.stringify(cfg))
      return json({ ok: true, cfg })
    }
    if (url.pathname === '/edit') {
      const on = url.searchParams.get('on') === '1'
      if (modelWin) modelWin.webContents.send('edit-mode', on)
      if (ctrlWin) ctrlWin.webContents.send('edit-mode-ack', on)
      log('[http] edit ->', on ? 'on' : 'off')
      return json({ ok: true, edit: on })
    }
    if (url.pathname === '/show') {
      modelWin && modelWin.show(); ctrlWin && ctrlWin.show(); return json({ ok: true })
    }
    if (url.pathname === '/hide') {
      modelWin && modelWin.hide(); ctrlWin && ctrlWin.hide(); return json({ ok: true })
    }
      if (url.pathname === '/open') {
        const target = url.searchParams.get('url') || ''
        // 只允许打开本机服务，避免被当成任意协议跳板
        if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(target)) {
          return json({ ok: false, error: '只允许本地地址' }, 400)
        }
        shell.openExternal(target).catch(() => {})
        return json({ ok: true, opened: target })
      }
    if (url.pathname === '/focusmodel') {
      if (modelWin) { modelWin.show(); modelWin.moveTop() }
      return json({ ok: true })
    }
    res.writeHead(404); res.end('not found')
  })
  srv.on('error', (e) => log('[http] control server error:', e.message))
  srv.listen(8791, '127.0.0.1', () => log('[http] control on 8791'))
}

ipcMain.handle('pet:setClickThrough', (_e, on) => {
  if (!modelWin) return false
  modelWin.__passthrough = !!on
  try { modelWin.setIgnoreMouseEvents(!!on, { forward: true }); return true } catch { return false }
})

ipcMain.handle('pet:moveCtrlBy', (_e, d) => {
  if (!ctrlWin || !d) return false
  const b = ctrlWin.getBounds()
  ctrlWin.setBounds({
    x: Math.round(b.x + (d.dx || 0)),
    y: Math.round(b.y + (d.dy || 0)),
    width: b.width, height: b.height,
  })
  return true
})

ipcMain.handle('pet:moveModelBy', (_e, d) => {
  if (!modelWin || !d) return false
  const b = modelWin.getBounds()
  modelWin.setBounds({
    x: Math.round(b.x + (d.dx || 0)),
    y: Math.round(b.y + (d.dy || 0)),
    width: b.width, height: b.height,
  })
  return true
})

ipcMain.handle('pet:fitModel', (_e, size) => {
  if (!modelWin || !size) return false
  const w = Math.max(120, Math.round(size))
  const b = modelWin.getBounds()
  const cx = b.x + Math.round(b.width / 2)
  const cy = b.y + Math.round(b.height / 2)
  modelWin.setBounds({ x: cx - Math.round(w / 2), y: cy - Math.round(w / 2),
                       width: w, height: w })
  saveBounds(BOUNDS_MODEL, modelWin)
  return true
})

ipcMain.handle('pet:editMode', (_e, on) => {
  if (modelWin) modelWin.webContents.send('edit-mode', !!on)
  if (ctrlWin) ctrlWin.webContents.send('edit-mode-ack', !!on)
  log('[ipc] editMode ->', on ? 'on' : 'off')
  return true
})

ipcMain.handle('pet:relay', (_e, msg) => {
  if (!msg) return false
  if (msg.kind === 'lists') {
    if (ctrlWin) ctrlWin.webContents.send('lists', msg.data)
    return true
  }
  if (modelWin) modelWin.webContents.send('relay', msg)
  return true
})

ipcMain.handle('pet:lists', (_e, data) => {
  if (ctrlWin) ctrlWin.webContents.send('lists', data)
  return true
})

// 模型 profile 只允许读取本地文件并经过白名单规范化；页面不接收任意 URL。
ipcMain.handle('pet:loadModelConfig', () => {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.local.json'), 'utf8'))
    return modelConfig.normalizeModelConfig(raw && raw.model)
  } catch {
    return modelConfig.normalizeModelConfig(null)
  }
})

// 状态落盘：渲染进程把 cfg（和可选的 body 快照）交上来，主进程负责校验 + 原子写
ipcMain.handle('pet:saveState', (_e, payload) => {
  const p = payload || {}
  return bodyStore.save(stateCodec.encode(p.cfg, p.body))
})

// 读回来。解码失败不抛：降级成默认值并把原因带回去，渲染进程照常启动
ipcMain.handle('pet:loadState', () => {
  const raw = bodyStore.load()
  const decoded = stateCodec.decode(raw)
  if (!decoded.ok) log('[state] 加载降级:', decoded.reason)
  return decoded
})

ipcMain.handle('pet:getState', () => ({
  model: modelWin ? modelWin.getBounds() : null,
  ctrl: ctrlWin ? ctrlWin.getBounds() : null,
  passthrough: modelWin ? !!modelWin.__passthrough : false,
}))

app.whenReady().then(async () => {
  // 先起静态服务再建窗口：窗口创建时必须使用安全同源 http。
  await startStatic()
  createModelWindow()
  createControlWindow()

  const regF8 = globalShortcut.register('F8', () => {
    if (!modelWin) return
    const on = !!modelWin.__passthrough
    modelWin.__passthrough = !on
    modelWin.setIgnoreMouseEvents(!on, { forward: true })
    log('[hotkey] F8 ->', !on ? '穿透' : '接管')
  })
  log('register F8 ->', regF8 ? 'ok' : 'FAILED')

  const regF9 = globalShortcut.register('F9', () => {
    if (!modelWin) return
    const show = !modelWin.isVisible()
    show ? (modelWin.show(), ctrlWin && ctrlWin.show()) : (modelWin.hide(), ctrlWin && ctrlWin.hide())
    log('[hotkey] F9 ->', show ? 'show' : 'hide')
  })
  log('register F9 ->', regF9 ? 'ok' : 'FAILED')

  startControlServer()
}).catch((e) => {
  log('[startup] 安全启动失败:', e && e.message ? e.message : String(e))
  app.quit()
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  // 退出前把防抖队列里没落盘的写掉，否则最后一次调整会丢
  const flushed = bodyStore.flush()
  log('[state] 退出落盘:', flushed ? 'ok' : '失败', bodyStore.stats().lastError || '')
  if (staticSrv) staticSrv.close().catch(() => {})
})