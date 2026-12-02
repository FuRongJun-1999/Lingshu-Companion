# 身体库 · body/

桌宠的「身体」部分——只负责**让模型动起来**，不负责记忆、对话、人格。
抽出来的目的：同一张脸能被别的前端复用（比如 QQ 端想要同样的表情和口型）。

## 为什么不放在模型页里

原来这三件事直接写在 `renderer/model.js`（556 行）里：

- 待机摆动（头/耳/呆毛/头发/视线/表情轮换）
- 姿态注入（逐帧写回、到期还原）
- 口型平滑（张快闭慢）

它们和 Live2D 混在一起，导致：

1. 改一个振幅要动整个文件
2. 没有任何测试能跑（必须先起 Electron + 加载模型）
3. 别的前端想复用只能整份拷走

现在核心是**纯逻辑**：不读时钟、不碰 DOM、不认识 Cubism，参数通过 `setParam(name, value)` 下发。
所以能在 Node 里直接测。

## 结构

```
body/
  core/
    mouth.js    口型平滑（纯状态机）
    pose.js     姿态注入与还原（纯状态机）
    idle.js     待机摆动 / 视线 / 表情轮换（纯逻辑）
    fps.js      帧率策略（纯决策）
    guard.js    控制口来源校验（纯函数）
    state.js    CFG 校验/夹范围/查询参数解析（纯函数）
  adapters/
    live2d.js   把 setParam 接到 Cubism 参数表；拦 NaN、参数不可写只报一次
    store.js    状态落盘：原子写 + 坏文件隔离 + 防抖（Node 侧）
  index.js      createBody：把三个核心模块串成每帧一次 tick
  test/         156 项离线测试，不需要 Electron
```

## 用法

浏览器（`model.html` 已按这个顺序加载）：

```html
<script src="../body/core/mouth.js"></script>
<script src="../body/core/pose.js"></script>
<script src="../body/core/idle.js"></script>
<script src="../body/index.js"></script>
```

```js
const body = createBody({
  sink: createLive2dSink(model.internalModel.coreModel, { onError: report }),
  setExpression: (name) => setExpression(name),
  onError: (msg) => report(String.fromCharCode(39) + 'body: ' + String.fromCharCode(39) + ' + msg),
})

// 每帧一次，必须在内部 update 之后（否则参数会被重置回默认）
im.update = function (dt, now) {
  origUpdate(dt, now)
  body.tick()
}

body.setMouth(80)                      // 桥推 0-100
body.applyPose({ ParamAngleX: 25 }, 900)
body.snapshot()                        // 状态快照（可落盘）
body.restore(snap)
```

## 每帧顺序（不能改）

```
pose -> idle -> mouth
```

- pose 先写：姿态占用的参数，待机要让位（否则两边抢同一批参数）
- mouth 最后写：`ParamMouthOpenY` 只有一个写者
- 整体必须在 `internalModel.update()` **之后**：它会把没有 motion 驱动的参数重置回默认

## 参数范围坑

| 参数 | 范围 |
|---|---|
| `ParamAngleX/Y/Z` | ±30 |
| `LEar*` / `REar*` / `Hat2ph*` / `FrontHair*` | ±1 |

混用会写飞。`idle.js` 里头发做了 ±0.8 限幅，耳朵/呆毛按 ±1 设计。

## 测试

```bash
npm test
```

| 文件 | 内容 |
|---|---|
| `core.test.cjs` | 口型收敛、姿态还原、帧率档位、待机参数范围 |
| `body.test.cjs` | 装配顺序、快照恢复、非法值拦截 |
| `guard.test.cjs` | 来源校验、变更授权、ACAO 回显 |
| `integration.test.cjs` | 页面加载顺序、路径存在、旧实现无残留 |
| `state.test.cjs` | CFG 校验夹范围、查询参数解析、原子写、坏文件隔离、防抖合并 |

## 状态落盘

窗口位置存在 `_bounds_*.json`；显示偏好存在 `_pet_state.json`，分开是因为
几何丢了只是位置不对，偏好丢了是用户调过的构图白调。

三个必须做对的地方：

1. **原子写**：先写 `.tmp` 再 rename。直接覆盖时进程被杀 = 半个 JSON
2. **坏文件隔离**：解析失败改名成 `.corrupt-<时间戳>`，不让它每次启动都崩
3. **防抖合并**：连续调整只写一次；退出前 `flush()` 把队列里没写的写掉

读进来还要过一遍校验：认不出的键丢掉，超范围的夹回区间，类型不对回默认。
所以 `decode()` 永远返回可用的 cfg，调用方不用再判空。
## 同源静态服务（`../static-server.js`）

为什么必须有它：页面原来是 `file://` 加载，纹理来自 `http://127.0.0.1:8770`，属跨源。
跨源纹理进 WebGL 会污染画布，所以只能 `webSecurity: false`——那等于关掉整个渲染进程的同源策略。

现在由主进程内置一个静态服务，把页面和资源放在同一个源下：

```
/pet/*   →   pet/（renderer + body）
/*       →   资源目录（lib + model）
```

页面 origin = 纹理 origin，`webSecurity: true` 才成立。当前桌宠启动策略是静态服务起不来即安全退出，不再回退 `file://`。
（此时 webSecurity 保持 false），不白屏。

资源目录按顺序取：`PET_ASSET_DIR` 环境变量 → `pet/config.local.json` 的 `assetDir` →
`pet/assets/live2d`。

CSP 在页面用 `<meta>` 声明。model 页必须含 `'unsafe-eval'`——PixiJS 6 运行时用
`new Function` 生成 shader，去掉它模型直接加载失败；脚本来源仍限死 `'self'` 与 `127.0.0.1`。

## 还没做到的

- **状态落盘只覆盖显示偏好**：`snapshot()` 能序列化姿态/口型/视线，但没接持久化。
- **待机表情清单是硬编码**：能读出模型有哪些表情，但「哪些适合待机」写死在库里的 5 个。
- **多模型适配**：参数名（`Hat2pha`/`LEar1`/`默认体型`）绑死这个模型，换模型会静默降级。
