// model.js · 模型窗口（只渲染，无 UI）
//
// 功能名：Live2D 渲染与指令消费
// 生效条件：pixi + cubism4 + CubismCore 已加载；模型服务 8770
// 子功能：加载模型 / 隐藏冗余部件 / 缩放适配 / 桥指令（姿态·表情·动作）/ 口型 SSE / 配置热更新
// 执行：随 model.html 加载
// 验证方式：模型显示且背景透明；桥发 /pose 时姿态变化
// 不适用条件：
//   - 本窗口无 UI；所有操作在控制窗口
//   - 配置来自控制窗口，通过 DOM 自定义事件 relay-cfg 传入

const BRIDGE = 'http://127.0.0.1:8789'
let MODEL_URL = '/model/大肥鱼.model3.json'
let HIDDEN_PARTS = ['Part46']

let model = null
let body = null      // 身体库实例（待机/姿态/口型）
let app = null
let lastSeq = 0
let failures = 0
const BACKOFF = [500, 2000, 8000, 30000]

// 默认上半身构图（直播用）；可在控制面板切全身/特写
const CFG = { zoom: 1.6, viewY: 0.62, fps: 60, blink: true, idle: true }

// ── 状态落盘 ──
// 主进程负责校验、防抖和原子写；这里只把当前 CFG 交上去。
// 读不到或数据坏了，主进程会降级成默认值并带 reason 回来，不阻塞启动。
async function restoreState() {
  try {
    if (!window.pet || !window.pet.loadState) return
    const r = await window.pet.loadState()
    if (!r || !r.cfg) return
    Object.assign(CFG, r.cfg)
    report((r.ok ? '状态已恢复' : ('状态降级: ' + (r.reason || '')))
      + ' zoom=' + CFG.zoom + ' viewY=' + CFG.viewY + ' fps=' + CFG.fps)
  } catch (e) { report('状态恢复失败: ' + (e && e.message)) }
}

function saveState() {
  try {
    if (window.pet && window.pet.saveState) window.pet.saveState({ cfg: CFG })
  } catch {}
}

function report(text) {
  // 标题只保留最后一条，排查时会被后来的覆盖掉，所以同时进控制台。
  // 主进程的 console-message 转发会把它写进 _main.log。
  try { document.title = 'model|' + text } catch {}
  try { console.log('[body] ' + text) } catch {}
}

function applyTransform() {
  if (!model) return
  model.scale.set(1)
  const base = Math.min(
    (window.innerWidth * 0.98) / model.width,
    (window.innerHeight * 0.99) / model.height,
  )
  model.scale.set(base * CFG.zoom)
  model.x = (window.innerWidth - model.width) * 0.5
  // viewY: 0 = 底边对齐窗口底（全身可见）；1 = 顶边对齐窗口顶（露头部）
  // 中间值线性插值，0.6 约等于上半身构图
  const bottomY = window.innerHeight - model.height
  model.y = bottomY * (1 - CFG.viewY)
}

function applyFps() {
  // 初始化阶段先应用恢复的配置；后续自适应策略通过 setFps 做上限约束。
  try { app.ticker.maxFPS = Math.max(0, Number(CFG.fps) || 0) } catch {}
}

function applyBlink() {
  if (!model) return
  try {
    const mm = model.internalModel.motionManager
    if (mm && mm.eyeBlink) {
      mm.eyeBlink.enabled = !!CFG.blink
      if (mm.eyeBlink._enabled !== undefined) mm.eyeBlink._enabled = !!CFG.blink
    }
  } catch {}
}

async function boot() {
  if (typeof PIXI === 'undefined') throw new Error('PIXI 未加载')
  if (!PIXI.live2d) throw new Error('PIXI.live2d 未注册')

  app = new PIXI.Application({
    backgroundAlpha: 0,
    antialias: false,
    autoDensity: true,
    premultipliedAlpha: false,
    resolution: window.devicePixelRatio || 1,
    resizeTo: window,
  })
  const view = app.view
  view.style.pointerEvents = 'none'
  document.getElementById('stage').appendChild(view)

  const profile = window.pet && window.pet.loadModelConfig
    ? await window.pet.loadModelConfig() : null
  const modelPath = profile && profile.modelPath ? profile.modelPath : 'model/大肥鱼.model3.json'
  HIDDEN_PARTS = profile && Array.isArray(profile.hiddenParts) ? profile.hiddenParts : ['Part46']
  MODEL_URL = new URL('/' + modelPath, window.location.origin).href

  report('请求模型 ' + modelPath)
  model = await PIXI.live2d.Live2DModel.from(MODEL_URL, { autoInteract: false })
  app.stage.addChild(model)

  // 模型专属隐藏部件来自本地 model profile；无效 ID 在不同模型上会安全忽略。
  for (const partId of HIDDEN_PARTS) {
    try { model.internalModel.coreModel.setPartOpacityById(partId, 0) } catch {}
  }

  // 先把上次的偏好读回来，再套用——顺序反了会让首帧用默认构图闪一下
  await restoreState()

  applyTransform()
  applyFps()
  applyBlink()
  window.addEventListener('resize', applyTransform)
  report('就绪')

  // 上报表情/动作列表给控制窗口（枚举逻辑在身体库的适配器里）
  try {
    const expressions = discoverExpressions(model)
    MODEL_EXPRESSIONS = new Set(expressions)
    window.pet && window.pet.reportLists({
      expressions,
      motions: discoverMotions(model),
    })
  } catch {}

  // 接收控制窗口转发的配置/指令
  try {
    window.pet && window.pet.onRelay((msg) => {
      if (!msg) return
      window.dispatchEvent(new CustomEvent('relay-' + msg.kind, { detail: msg.data }))
    })
  } catch {}

  // 关掉物理与呼吸：两者都会每帧覆盖 ParamAngleX/Y/Z。
  // 物理覆盖头/耳/手/身体（292 个参数），呼吸覆盖头部角度。
  if (PHYSICS_OFF) {
    try {
      const im0 = model.internalModel
      if (im0.physics) im0.physics = null
      if (im0.breath) im0.breath = null
      // lipSync 会独占 ParamMouthOpenY（写后立刻读回 0），关掉改用我们自己的包络
      if (im0.lipSync) im0.lipSync = null
      report('物理+呼吸+lipSync 已关（换取完全控制）')
    } catch (e) { report('关闭失败:' + e.message) }
  }

  // 身体库装配：待机/姿态/口型三件套已抽到 ../body/，这里只负责接线。
  // sink 把核心模块的参数写入接到 Cubism 参数表上，核心模块本身不认识 Live2D。
  try {
    body = createBody({
      sink: createLive2dSink(model.internalModel.coreModel, { onError: (m) => report(m) }),
      setExpression: (n) => setExpression(n),
      onError: (m) => report('body: ' + m),
    })
    report('身体库已装配')
  } catch (e) { report('身体库装配失败: ' + e.message) }

  // 姿态注入点：包装 updateNaturalMovements。
  // update() 的顺序是 updateFocus → updateNaturalMovements（idle motion 在这写参数）
  // → physics → draw。放在 ticker 里会被 idle motion 覆盖，必须插在它之后。
  try {
    const im = model.internalModel
    // 必须挂在整个 update 之后：内部 coreModel.update() 会把没有
    // motion / expression 驱动的参数重置回默认，之前的写入都会被抹掉。
    const origUpdate = im.update.bind(im)
    im.update = function (dt, now) {
      origUpdate(dt, now)
      // 顺序由身体库保证：姿态 → 待机 → 口型
      try { body && body.tick() } catch {}
      tickMouthPlan()
    }
    report('姿态注入已挂载(update 之后)')
  } catch (e) {
    report('注入挂载失败:' + e.message)
  }

  // 调试入口：可通过控制窗口 eval 调用
  window.__poseTest = (params, stopIdle) => {
    const core = model.internalModel.coreModel
    const mm = model.internalModel.motionManager
    if (stopIdle) {
      try { mm.stopAllMotions() } catch {}
      try { mm.groups.idle } catch {}
    }
    for (const [k, v] of Object.entries(params || {})) {
      try { core.setParameterValueById(k, Number(v)) } catch (e) { return 'fail:' + k }
    }
    return 'ok'
  }
  window.__stopIdle = () => {
    try {
      const mm = model.internalModel.motionManager
      mm.stopAllMotions()
      // 清空 idle 组，防止自动重播
      if (mm.groups && mm.groups.idle !== undefined) mm.groups.idle = undefined
      return 'stopped'
    } catch (e) { return 'err:' + e.message }
  }
  window.__paramInfo = (p) => {
    try {
      const core = model.internalModel.coreModel
      return {
        value: core.getParameterValueById(p),
        default: core.getParameterDefaultValueById ? core.getParameterDefaultValueById(p) : null,
        max: core.getParameterMaximumValueById ? core.getParameterMaximumValueById(p) : null,
        min: core.getParameterMinimumValueById ? core.getParameterMinimumValueById(p) : null,
      }
    } catch (e) { return 'err:' + e.message }
  }


  // ── 帧率策略：按焦点与空闲程度降帧，长期挂机不吃 CPU ──
  // 实测结论：Electron 的 document.visibilityState 对「被别的窗口遮挡」不敏感
  //（遮挡时仍是 visible），只有最小化/隐藏才变 hidden。
  // 所以降帧依据是 focus / hidden / 空闲时长，不是 visibilitychange 单独判断遮挡。
  const FPS_ACTIVE = 60
  const FPS_BLUR = 20
  const FPS_IDLE = 8
  let curFps = FPS_ACTIVE
  let lastAct = performance.now()

  function setFps(n) {
    // 不能只比较 curFps：ticker.maxFPS 可能被外部改过（调试/CFG 重设），
    // 那样 curFps 相同就永远修不回来。两边都对齐才算无事可做。
    const configured = Math.max(0, Number(CFG.fps) || 0)
    const effective = configured === 0
      ? (n === FPS_ACTIVE ? 0 : n)
      : (n <= 0 ? configured : Math.min(n, configured))
    if (curFps === effective) {
      try { if (app.ticker.maxFPS !== effective) app.ticker.maxFPS = effective } catch {}
      return
    }
    curFps = effective
    try { app.ticker.maxFPS = effective } catch {}
    report('fps ' + effective)
  }
  // 暴露给调试与外部验证（也是真实使用中降帧策略的唯一入口）
  window.__fps = { set: setFps, get: () => ({ cur: curFps, max: app.ticker.maxFPS, started: app.ticker.started }) }

  window.addEventListener('focus', () => {
    lastAct = performance.now()
    // 保险：任何一次 focus 都确保 ticker 在跑，防止 visibilitychange 停掉后再不恢复
    try { if (!app.ticker.started) app.ticker.start() } catch {}
    setFps(FPS_ACTIVE)
  })
  window.addEventListener('blur', () => setFps(FPS_BLUR))
  for (const ev of ['mousemove', 'mousedown', 'wheel', 'keydown']) {
    window.addEventListener(ev, () => { lastAct = performance.now() }, { passive: true })
  }

  // 空闲降帧：失焦且 30 秒没交互就降到 8fps
  setInterval(() => {
    // 口型包络还没放完就别降帧：降下去口型会明显粘滞。
    if (mouthPlan) { setFps(FPS_ACTIVE); return }
    if (!document.hasFocus()) {
      const idle = performance.now() - lastAct
      setFps(idle > 30000 ? FPS_IDLE : FPS_BLUR)
    }
  }, 5000)

  // 最小化/隐藏：彻底停 ticker（这时 visibilityState 才变 hidden）
  // 注意：Electron 里窗口被别的窗口遮挡时 hidden 不会变 true（只有最小化才变），
  // 所以这里只处理最小化，停 ticker 后由 focus / 恢复事件负责重启。
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      try { app.ticker.stop() } catch {}
    } else {
      try { app.ticker.start() } catch {}
      lastAct = performance.now()
      setFps(FPS_ACTIVE)
    }
  })

  // 兜底：每 10 秒检查一次 ticker 是否意外停住（隐藏期间被 stop 但没收到恢复事件）
  setInterval(() => {
    try {
      if (!document.hidden && !app.ticker.started) {
        app.ticker.start()
        setFps(document.hasFocus() ? FPS_ACTIVE : FPS_BLUR)
      }
    } catch {}
  }, 10000)

  poll()
  openMouthStream()
}

// ── 指令 ──
// 模型自带的表情列表；不在列表里的名字要报出来，别静默失败。
let MODEL_EXPRESSIONS = new Set()

function setExpression(name) {
  if (!model) return false
  if (MODEL_EXPRESSIONS.size && !MODEL_EXPRESSIONS.has(name)) {
    report('模型没有这个表情：' + name)
    return false
  }
  try { model.expression(name); report('表情 ' + name); return true }
  catch { report('表情失败：' + name); return false }
}
function playMotion(group, index) {
  if (!model) return false
  try { model.motion(group, index); report('动作 ' + group + '#' + index); return true }
  catch { return false }
}

// ── 物理开关 ──
// 这个模型 57% 的参数（含头 ParamAngle、耳 LEar、手 LArm、身体 ParamBodyAngle）
// 都是 physics3 的输出，物理开着时写不进去。
// 关掉物理换取完全控制，代价是头发/裙子不再自然飘动——但可以用代码模拟摆动。
const PHYSICS_OFF = true

// ── 待机自动活动 ──
// 摆动/视线/表情轮换的实现已抽到 ../body/core/idle.js，
// 这里不再保留副本；参数范围与滞后逻辑的说明见那个文件。

// ── 姿态与口型：实现在 ../body/core/，这里只留对外接口 ──
// 逐帧写回、到期还原、平滑插值都在库里；原先这三段直接写在模型页里，
// 别的前端（比如 QQ 端想要同一张脸）没法复用。

/** 应用一组姿态参数，holdMs 后自动还原。返回 false = 无参数或未就绪。 */
function applyPose(params, holdMs) {
  if (!model || !body) return false
  const ok = body.applyPose(params, holdMs)
  if (ok) report('姿态 ' + Object.keys(params || {}).join(','))
  return ok
}

/** 桥推送 0-100；平滑与写参数都由身体库负责。 */
function setMouth(v) {
  if (body) body.setMouth(v)
}

// ── 口型包络批次 ──
// 说话前一次拿到整段包络，按本地时钟逐帧消费：不再每 25ms 发一次 HTTP。
let mouthPlan = null

function applyMouthPlan(points) {
  const clean = []
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== 2) continue
    const t = Number(p[0])
    const v = Number(p[1])
    if (!Number.isFinite(t) || t < 0 || !Number.isFinite(v)) continue
    clean.push([t, Math.max(0, Math.min(100, v))])
  }
  if (!clean.length) return false
  mouthPlan = { start: performance.now(), idx: 0, points: clean }
  mouthPlan.end = mouthPlan.start + clean[clean.length - 1][0]
  lastAct = performance.now()
  setFps(FPS_ACTIVE)
  return true
}

function tickMouthPlan() {
  if (!mouthPlan) return
  const elapsed = performance.now() - mouthPlan.start
  while (mouthPlan.idx < mouthPlan.points.length && mouthPlan.points[mouthPlan.idx][0] <= elapsed) {
    setMouth(mouthPlan.points[mouthPlan.idx][1])
    mouthPlan.idx++
  }
  if (mouthPlan.idx >= mouthPlan.points.length) mouthPlan = null
}

// ── 轮询桥 ──
function schedulePoll(d) { setTimeout(pollOnce, d) }
async function pollOnce() {
  try {
    const res = await fetch(BRIDGE + '/cmds?since=' + lastSeq, { cache: 'no-store' })
    failures = 0
    if (!res.ok) return schedulePoll(BACKOFF[0])
    const batch = await res.json()
    if (batch && batch.gap) {
      report('bridge command gap after seq ' + lastSeq + '; oldest=' + batch.oldest)
      if (Number.isSafeInteger(batch.oldest) && batch.oldest > 0) lastSeq = batch.oldest - 1
    }
    for (const cmd of (batch && Array.isArray(batch.commands) ? batch.commands : [])) {
      if (!cmd || !Number.isSafeInteger(cmd.seq) || cmd.seq <= lastSeq) continue
      lastSeq = cmd.seq
      if (cmd.kind === 'motion') playMotion(cmd.group || 'Gesture', cmd.index || 0)
      else if (cmd.kind === 'pose' && cmd.params) applyPose(cmd.params, cmd.ms)
      else if ((cmd.kind === 'expression' || !cmd.kind) && typeof cmd.name === 'string' && cmd.name) setExpression(cmd.name)
    }
    schedulePoll(BACKOFF[0])
  } catch {
    failures++
    schedulePoll(BACKOFF[Math.min(failures, BACKOFF.length - 1)])
  }
}
function poll() { schedulePoll(0) }

function openMouthStream() {
  try {
    const es = new EventSource(BRIDGE + '/mouth-stream')
    es.addEventListener('message', ev => {
      const raw = String(ev.data == null ? '' : ev.data).trim()
      if (raw.charAt(0) === '{') {
        try {
          const msg = JSON.parse(raw)
          if (msg && Array.isArray(msg.plan) && applyMouthPlan(msg.plan)) return
        } catch {}
      }
      const v = Number(raw)
      if (!Number.isFinite(v)) return
      if (v > 1) {
        lastAct = performance.now()
        setFps(FPS_ACTIVE)
      }
      setMouth(v)
    })
    es.addEventListener('error', () => { es.close(); setTimeout(openMouthStream, 3000) })
  } catch {}
}

// ── 控制窗口通过 preload 转发的配置 ──
window.addEventListener('relay-cfg', (e) => {
  const c = e.detail || {}
  if (Number.isFinite(c.zoom)) CFG.zoom = c.zoom
  if (Number.isFinite(c.viewY)) CFG.viewY = c.viewY
  if (Number.isFinite(c.fps)) {
    CFG.fps = Math.max(0, c.fps)
    setFps(document.hasFocus() ? FPS_ACTIVE : (performance.now() - lastAct > 30000 ? FPS_IDLE : FPS_BLUR))
  }
  if (typeof c.blink === 'boolean') { CFG.blink = c.blink; applyBlink() }
  applyTransform()
  saveState()
  report('cfg ' + JSON.stringify(c).slice(0, 40))
})
window.addEventListener('relay-cmd', (e) => {
  const c = e.detail || {}
  if (c.type === 'expr' && c.name) {
    // 走 body：下发表情的同时锁住待机换表情，否则几秒后就被随机换掉
    if (body) body.applyExpression(c.name, c.holdMs)
    else setExpression(c.name)
  }
  else if (c.type === 'motion') playMotion(c.group, c.index)
})
window.addEventListener('relay-zoom', (e) => {
  const z = Number((e.detail || {}).zoom)
  if (Number.isFinite(z)) { CFG.zoom = z; applyTransform(); saveState(); report('zoom ' + z) }
})

// ── 编辑模式：左键拖动窗口、中键滚轮缩放 ──
let editMode = false
let dragFrom = null
let midDown = false

function setEditMode(on) {
  editMode = !!on
  // drag 区会吞掉 mousedown，编辑时改成 no-drag 才能手动处理
  document.body.style.webkitAppRegion = editMode ? 'no-drag' : 'drag'
  document.documentElement.style.webkitAppRegion = editMode ? 'no-drag' : 'drag'
  report(editMode ? '编辑中' : '普通')
}

try {
  window.pet && window.pet.onEditMode(setEditMode)
} catch {}

window.addEventListener('mousedown', (e) => {
  if (!editMode) return
  if (e.button === 1) { midDown = true; e.preventDefault(); return }
  if (e.button === 0) {
    dragFrom = { x: e.screenX, y: e.screenY }
    e.preventDefault()
  }
})

window.addEventListener('mousemove', (e) => {
  if (!editMode || !dragFrom) return
  const dx = e.screenX - dragFrom.x
  const dy = e.screenY - dragFrom.y
  if (!dx && !dy) return
  dragFrom.x = e.screenX
  dragFrom.y = e.screenY
  try { window.pet && window.pet.moveModelBy(dx, dy) } catch {}
})

window.addEventListener('mouseup', (e) => {
  if (e.button === 1) midDown = false
  if (e.button === 0) dragFrom = null
})

window.addEventListener('wheel', (e) => {
  if (!editMode && !midDown) return
  e.preventDefault()
  const cur = Math.round(Math.min(window.innerWidth, window.innerHeight))
  const step = e.deltaY > 0 ? -36 : 36
  const next = Math.max(160, Math.min(1400, cur + step))
  try { window.pet && window.pet.fitModel(next) } catch {}
  report('缩放 ' + next)
}, { passive: false })

// 触控板/鼠标中键按下时的滚动
window.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault() })

window.addEventListener('error', e => report('JS错误:' + (e.message || '?')))
window.addEventListener('DOMContentLoaded', () => {
  boot().catch(err => report('加载失败: ' + (err && err.message ? err.message : String(err))))
})
