# Lingshu-Companion

会记得你的 AI 桌宠。

不是那种"每次对话都从零开始"的聊天机器人——她说过的每一句话都写进长期记忆，
下次见到你时，她还记得上次聊到哪儿。

> 截图待补：docs/demo.png 尚未生成。桌宠本体是 Electron + Live2D，
> 需要启动后截一张，不放占位图。模型的形象参考图见 [4.2](#42-默认模型从哪来)。

## 她能做什么

- **直播弹幕对话** — 接 B 站直播间，弹幕进来 → 表情 + 台词 + 语音
- **语音输入** — 说话转文字，**先给你改字**，改完再发（不用全双工，因为专名总被听错）
- **桌面形象** — Live2D 模型，头部/耳朵/呆毛会动，说话有口型
- **长期记忆** — 写入灵枢大脑，跨会话记住每个观众

## 为什么不用全双工

试过。问题是**表音语义**：

```
灵枢  líng shū
林叔  lín shū     ← whisper 听不出区别
您叔  nín shū
```

声音里根本没有这个信息，模型只能靠上下文猜。而全双工没有纠错窗口——错了直接说出去，
LLM 还会基于错字继续往下聊，越聊越偏。

所以这里是**语音输入法模式**：

```
你说话 → ASR 转文字 → 显示在输入框 → 你改 → 发送 → LLM
                ↑
        人眼是最后一道闸
```

配套还有别名纠错表（`config/aliases.json`），把「林叔」「凌叔」「您叔」自动换成「灵枢」。

## 语音合成（TTS）

当前代码只实现一条链路：**本地 VoxCPM2 音色克隆**（HTTP），不是微软/Edge 自带声音。

- **服务**：容器 `cortico-tts`（镜像基于 Ubuntu 22.04 + CUDA，`docker run` 手动起，`--restart unless-stopped`），跑 `llama-tts-server`，加载 `VoxCPM2-BaseLM-F16.gguf` 与 `VoxCPM2-Acoustic-F16.gguf`，监听 `127.0.0.1:8010`，模型目录只读挂到容器 `/models`。
- **接口**：`POST /v1/audio/speech`（OpenAI 兼容形状）。`GET /health` 只报进程状态，**会假健康**——推理队列卡死时照样回 `ok`，所以本项目用 `probe_tts()` 实打实合成一句来判断。
- **参考音色（必须）**：`companion/assets/whale-voice.wav` + 同名 `whale-voice.txt`（**逐字转写**，文本与音频不一致会让音色跑偏）。建议 24 kHz 单声道、10 秒以上清晰人声。这两个文件不进仓库（见 `.gitignore`）。
- **配置**：`config/services.json` → `capabilities.tts.params.url`（默认 `http://127.0.0.1:8010`）与 `params.voice`（参考文件名）。**换声音＝换 wav/txt**，不用改代码；缺参考音色时 `synth_tts()` 直接失败，`probe_tts()` 会报 `音色参考缺失：<路径>`。
- **起服务**：本仓不提供这个推理容器的镜像和权重，需要自备 CUDA 环境 + GGUF 模型，或换成任何兼容 `/v1/audio/speech` 的 VoxCPM2 服务。起好后自检：

```bash
python -c "import sys; sys.path.insert(0,'companion'); import body; print(body.probe_tts())"
```

- **零部署兜底（`sapi`）**：用 Windows 自带的 `System.Speech`（系统默认中文语音，语速 0）。不联网、不占显存、不需要参考音色，代价是音色固定、不像克隆。切换方式：把 `config/services.json` 的 `capabilities.tts.current` 改成 `sapi`（或面板里选），`probe_tts()` 会走同一条合成路径验证。
- **微软 Edge 声音（`edge_tts`）**：仍是占位项，代码未实现合成与探活；要用得另写后端。

## QQ 桥接（私聊主人 / 群聊）

让同一个她通过 QQ 跟主人私聊、在群里说话，并能驱动桌面形象。

- **前置**：一个 QQ 小号 + OneBot v11 协议端（本项目按 SnowLuma 的 `config/onebot_3103225409.json` 读取 WS 地址与 token；其它实现只要兼容 OneBot v11 即可）。HTTP 3000 / WS 3001 是它的默认端口。
- **启动**：

```bash
python companion/qq_bridge.py --selftest   # 离线自检：密钥/灵魂/伴侣库/模型/信任表
python companion/qq_bridge.py              # 常驻，连 OneBot
```

- **配置**：`cp config/qq.local.example.json config/qq.local.json` 再按需改。字段：
  | 字段 | 说明 |
  |---|---|
  | `onebotConfig` | 协议端配置（读 `wsServers[0]` 的端口与 token） |
  | `soul` / `credentials` | 灵魂文件与密钥文件路径 |
  | `memoryLib` / `memoryRepo` | 伴侣记忆库与 `dsh-memory` 代码目录 |
  | `dataDir` | 信任表、群白名单、对话历史的存放目录（**不进仓库**） |
  | `ownerQQ` / `selfQQ` | 私聊唯一放行对象 / 机器人自己的号 |
  | `body.enabled` | 是否把回复接到桌面形象 |
  | `body.speakPrivate` / `body.speakGroup` | 私聊/群聊是否本地 TTS 出声（带口型） |

- **行为**：私聊只接 `ownerQQ`，其余在消息层丢弃；群聊每 10 条（或 90 秒）整理一次，主动回复 ≤3 次/分钟，被 @ 不受限；信任三态（观察/朋友/黑名单），黑名单入口即丢。
- **私事：记得住，但群里不说**。记忆是**一整份**，不按通道切分——私聊里发生的事、她和他之间的事，在群里一样想得起来（人格不分裂）。约束在嘴上：注入时会标 `[私事·你在群里不说]`，输出外审再拦一道。**不是记忆隔离，是说话规则。**
- **与桌宠的关系**：每次发出回复后，后台线程调 `companion/qq_body.py`，向 8789 发姿态与表情；私聊默认出声（`speakPrivate`），群聊默认只动表情。bridge 不在跑时只回文字，动作静默失败。
- **隐私**：`config/qq.local.json`、`data/`、音色参考都不进仓库；换模型后要同步改 `config/body-mapping.json` 的表情名。

## B 站养鱼插件对接（dsh-bili-whale）

[dsh-bili-whale](https://github.com/Alterssss/dsh-bili-whale) 是装在 DSH 里的独立插件：按作息自己刷 B 站、真看视频、写两本日记、把值得的分享出来。它和本仓是两套进程，靠通知对接。

- **插件侧安装**（在 DSH 里）：`git clone` 后 `dsh plugin --profile <你的 profile> add "link:<插件目录>"`，重启 DSH，设置页进「养鱼」扫码登录、填主人 UID 与口味。
- **本仓侧接收**：`python companion/whale_hook.py` 起一个只监听回环的端点（默认 `127.0.0.1:8796`）。
- **把插件通知指过来**：插件配置（`~/.dsh/bili-whale.config.json`）里设

  ```json
  "notify": { "type": "webhook", "url": "http://127.0.0.1:8796/notify", "template": "text" }
  ```

  需要校验时在 `config/whale.local.json` 填 `token`，请求头带 `X-Whale-Token`。
- **收到之后**：写 `data/whale/notifications.jsonl`（不进仓库），并驱动桌宠的姿态与表情；`body.speak=true` 时用本地 TTS 念出来（带口型）。
- **凭据各存各的**：插件在 `~/.bili-ai/`，本仓在 `config/secrets.json`，互不读取。
- **自检**：`curl http://127.0.0.1:8796/health` 看计数；插件的 `node tools/bili.mjs deps` 里「生物钟」一项只有在 DSH 插件宿主跑起来后才会变绿。

## 人格与工作身份（可缇是直播时的工作角色）

- **人格以灵魂文件为准**：用 `LINGSHU_SOUL` 或 `config.local.json` 的 `soul` 指路径。配了就只用它。
- **可缇**是直播时的工作身份（穿女仆服的主播），设定在 `companion/CONSTITUTION.md`。她**不是自我**：只有 `build_messages(..., channel="live")` 时才叠加，且明确标注「这是工作，不是你的自我，下播收起来」。QQ/桌宠对话走默认通道，不加载这份设定。
- 换工作不等于换人：工作里的表现不写进她对自己的判断，也不改变灵魂文件。
- **记忆库**：`config.local.json` 的 `memoryRoot` 决定这个项目读写哪个认知图，优先于机器级 `MDCG_ROOT`。直播与 QQ 统一用同一份库（本机是 `mdcg-companion`），DSH 本体继续用主库。
- 两份人设文件与 `config.local.json` 都不进仓库。
- 需要注意：同一份库里会同时有可缇与灵枢的经历，检索时按 `actor_id` 与条件区分，不靠"记得住"来混。

## 记忆网关（一个入口）

这一轮给模型看什么记忆，只由一个入口决定：`companion/context_gateway.py`。

关于 persona、工作身份与记忆反馈关系的讨论稿见 [人格动机与记忆反馈：桌面陪伴体设计参考](docs/persona-memory-feedback-theory.md)；它是理论参考，不改变运行行为，也不替代本节的安全/记忆边界。

- 候选卡来自档案与认知图召回，每张带 `source` / `confidence` / `status`。
- 网关做四件事：过滤（`sealed` / `quarantined` 不参与）、去重、排序（优先级 → 来源 → 可信度）、按预算整卡裁剪（`MEMORY_BUDGET`，默认 1000 字，不截半句）。
- 输出一段 `memory_block` 加一份引用清单：谁被用了、谁被丢了、为什么丢。回看时能对上。
- **人设、价值观、边界不走网关**——它们不是记忆卡，不能被"最近的记忆"改掉。

结构思路参考合作方《AI 大脑：图书馆计划》（<https://github.com/YDNh22844/ai-brain-library>，大肥鱼开源许可 1.0，版权 缘定奈何 / Y.D.Nh）的「一个入口」与「证据优先」两条；代码是独立实现，没有复制其文件。

## 说话风格（防八股）

AI 化的开场、总结腔和"永远承诺"会把她的语气冲淡。`companion/style_rules.py` 放了一组短规则（先给反应再解释、不说"作为 AI"、不承诺永远、不确定就说不确定、收尾不打包票），`persona.build_messages` 会把它拼进系统提示，排在动作约定之前。

输出侧只做检测：`style_rules.flags(text)` 命中常见 AI 腔时打一行 `[八股] …`，**不改写正文**——自动改写只会把语气换成另一种腔。可以手动检查一句话：

```bash
python companion/style_rules.py "作为 AI，我完全理解你的感受"
```

规则方向参考合作方教程《养鱼手册》的「防八股：20 组对照」（<https://github.com/YDNh22844/fishkeeping>），这里只取方向，没有照抄对照表。

## 前提：灵枢大脑

记忆功能依赖 [灵枢](https://github.com/FuRongJun-1999/dsh-memory) 认知图。

```bash
# 1. 克隆灵枢大脑
git clone https://github.com/FuRongJun-1999/dsh-memory vendor/lingshu

# 2. 或者用环境变量指向已有安装
set LINGSHU_ROOT=<本机灵枢安装目录>
```

没有灵枢也能跑，只是她不记事。

## 快速开始

### 1. 装依赖

```bash
pip install -r requirements.txt
# Node.js 18+ required for Electron, tests and the bundled bridge
cd pet && npm install
# 可选语音识别：pip install sounddevice numpy faster-whisper
```

### 2. 配置

```bash
copy config.local.example.json config.local.json
copy pet/config.local.example.json pet/config.local.json
```

按实际用途填写直播间号、B 站登录态与模型服务密钥；密钥写入 `config/secrets.json`，不要填进示例模板或提交。

| 字段 | 说明 |
|---|---|
| `bilibili.room_id` | 直播间房间号 |
| `bilibili.sessdata` | B 站登录态（F12 → Application → Cookies） |
| `llm.api_key` | 仅在 `config/secrets.json` 配置，不存在时配置面板会提示缺失 |

桌宠另外读 `pet/config.local.json`（同样在 `.gitignore` 里）。将**已获授权**的 Live2D Cubism 4 运行库与模型资源放入一个本地目录；默认是 `pet/assets/live2d`，也可用 `assetDir` 或环境变量 `PET_ASSET_DIR` 指定。模型资产及 Cubism Core 有各自的许可边界，本仓不打包、不自动下载；请使用你有权分发/使用的资源。

| 字段 | 说明 |
|---|---|
| `assetDir` | 本地资源根目录，含 `lib/` 与 `model/`；也可由 `PET_ASSET_DIR` 指定 |
| `model.modelPath` | 相对于资源根的 `.model3.json` 路径；只允许相对路径，拒绝 URL、绝对路径和 `..` 穿越 |
| `model.hiddenParts` | 可选部件 ID 白名单列表；未知 ID 会由模型运行库安全忽略 |

未提供有效模型资产时 Electron 会安全退出，不会假装启动成功。仓库自带的 8789 bridge 提供模型页命令轮询与口型 SSE；使用外部 bridge 时需由使用者自行确保服务已运行。若本地 bridge 因 Node.js 缺失或端口冲突未能启动，Companion 其余服务可能仍会启动，但桌宠表情、姿态和口型联动不可用。

**`config.local.json` 和 `config/secrets.json` 已在 `.gitignore` 里，不会被提交。**

### 3. Bridge（表情、姿态、口型联动）

默认 bridge 已包含在仓库，`python companion/start_all.py` 会尝试启动它并监听 `127.0.0.1:8789`；需要 Node.js 在 `PATH` 中。若选择外部兼容实现，可设置 `COMPANION_BRIDGE_DIR` 指向含 `bridge-server.mjs` 的目录。

本地实现位于 `bridge/bridge-server.mjs`。Python 写入端使用 JSON `POST /set`、`/motion`、`/pose`、`/mouth`、`/mouth-batch`；模型页通过 `GET /cmds?since=<seq>` 按序消费命令，并通过 `GET /mouth-stream` SSE 接收口型。

口型默认走 `/mouth-batch`：一次把整段包络（`{points: [[毫秒偏移, 0-100], …]}`）推给前端，由前端按本地时钟逐帧消费，不再每 25ms 建一次短连接；桥不支持该端点时自动退回逐帧 `/mouth`。命令队列有 512 项上限；消费落后导致旧命令被裁剪时，响应包含 `gap: true` 和最早保留序号。外部 bridge 需兼容相同接口；仓库内契约由 HTTP/SSE 集成测试覆盖。

### 4. 启动

```bash
python companion/start_all.py
```

或者双击 `启动.bat`。启动器不会自动安装 Node.js、Live2D 模型资产或 Cubism 运行库；如选用外部 bridge，也须自行准备。

### 4.1 资源目录结构

将你有权使用的资源按下列结构放入 `assetDir`：

```text
<assetDir>/
├── lib/
│   ├── pixi.min.js
│   ├── live2dcubismcore.min.js  # Cubism Core，需遵守官方许可
│   └── cubism4.min.js
└── model/
    └── <模型名>.model3.json  # 及其引用的 moc3、纹理、motion、expression 等文件
                              # 默认即 model/大肥鱼.model3.json，来源见 4.2
```

默认 profile 使用 `model/大肥鱼.model3.json` 和 `Part46` 隐藏映射；替换模型时在 `pet/config.local.json` 的 `model` 对象填写相对 `.model3.json` 路径与可选 `hiddenParts`。

演出词到模型能力的映射（表情名、姿态参数、道具动作）放在 `config/body-mapping.json`，改模型时改这份配置即可，不用动代码；文件缺失或格式不对时 `companion/marks.py` 退回内置默认。模型没有的表情会被渲染端明确报出来（`模型没有这个表情：xxx`），不会再静默失败。

### 4.2 默认模型从哪来

默认模型「大肥鱼」（DeepSeek 小鲸鱼）由 B 站 UP 主 **神宫凉子** 免费分享，原帖连 PSD 一起给了：

- 发布页：<https://www.bilibili.com/video/BV1KmxY66EZ3/>
- 标题：【免费live2D模型】大肥鱼人手一只的时代到了！？｜Deepseek小鲸鱼｜连带psd一起分享！

![默认模型「大肥鱼」形象参考](docs/live2d-reference.png)

> 上图是作者原帖的发布图，仅作模型识别参考，版权归原作者**神宫凉子**；如作者要求，可随时从本仓库移除。

本仓库**不附带、不转存**这套资源（体积大，授权归原作者）。请按作者在原帖里的说明自行下载，解压后把 `大肥鱼.model3.json` 和它引用的 `moc3`、纹理、`physics3`、表达式/动作目录整体放进 `<assetDir>/model/`，Cubism 4 运行库放进 `<assetDir>/lib/`，就能和默认 profile 对上。

二次分发或商用请遵守原作者在原帖中的要求；本仓库只提供下载入口，不代替授权。

## 外部组件与获取方式

本仓不分发下列组件（体积或许可原因），请从官方/上游自行获取后按表放置：

| 组件 | 用途 | 获取地址 | 放置位置 |
|---|---|---|---|
| Cubism Core（`live2dcubismcore.min.js`） | Live2D 渲染核心 | Live2D 官方 Cubism SDK for Web：<https://www.live2d.com/download/cubism-sdk/download-web/>（许可协议不允许随 GitHub 分发） | `<assetDir>/lib/` |
| Cubism 4 运行库（`cubism4.min.js`） | Live2D 与 Pixi 桥接 | [guansss/pixi-live2d-display](https://github.com/guansss/pixi-live2d-display)；CDN 可直接取 <https://cdn.jsdelivr.net/npm/pixi-live2d-display/dist/cubism4.min.js> | `<assetDir>/lib/` |
| PixiJS 6（`pixi.min.js`） | 渲染底座（本机实测 6.5.10） | [pixijs/pixijs v6.5.10](https://github.com/pixijs/pixijs/tree/v6.5.10)；或 <https://unpkg.com/pixi.js@6.x/dist/browser/pixi.min.js> | `<assetDir>/lib/` |
| 默认模型「大肥鱼」 | 默认形象 | B 站 UP 主神宫凉子原帖：<https://www.bilibili.com/video/BV1KmxY66EZ3/>（见 [4.2](#42-默认模型从哪来)） | `<assetDir>/model/` |
| TTS 运行时 `llama-tts-server` | VoxCPM2 推理服务（8010） | 上游 [tc-mb/llama.cpp-omni](https://github.com/tc-mb/llama.cpp-omni)（MIT）；预编译二进制见 [Phantivia/llama.cpp-omni](https://github.com/Phantivia/llama.cpp-omni) 的 `tts-*` release | 任意目录，监听 8010 |
| TTS 模型权重 | `VoxCPM2-BaseLM-F16.gguf`、`VoxCPM2-Acoustic-F16.gguf` | [DennisHuang648/VoxCPM2-GGUF](https://huggingface.co/DennisHuang648/VoxCPM2-GGUF)（由 [openbmb/VoxCPM2](https://huggingface.co/openbmb/VoxCPM2) 转换，许可见模型卡） | 挂进容器 `/models` |
| 灵枢大脑（可选） | 长期记忆 | [FuRongJun-1999/dsh-memory](https://github.com/FuRongJun-1999/dsh-memory) | `vendor/lingshu` 或 `LINGSHU_ROOT` |

说明：

- 带 CUDA 的 Windows 版还需要 NVIDIA 运行库，可用 [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) 发布的 `cudart-llama-bin-win-cuda-*.zip`；这些 DLL 不随本仓分发。
- 对齐器（Qwen3-ForcedAligner）本仓未启用（`/health` 里 `aligner:false`），需要时自行用 [Qwen/Qwen3-ForcedAligner-0.6B-hf](https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B-hf) 转换。
- 各组件的授权以各自上游为准；本仓只提供获取入口，不代替授权判断。

## 端口

| 端口 | 用途 |
|---|---|
| 8789 | 本地 bridge（Python ↔ 桌宠命令队列与口型 SSE） |
| 8776–8778 | 桌宠静态服务备用端口（仅当 8770 被占用） |
| 8791 | 桌宠控制（齿轮/窗口） |
| 8792 | 对话记录 + 输入框 |
| 8793 | 服务配置 |
| 8795 | 模型控制（23 表情 / 30 姿态） |
| 8770 | 桌宠静态服务（页面 + 模型资源，主进程内置） |

### 本地网页服务的来源校验

8792（对话记录/发送/录音）与 8793（服务商配置/连通性测试）只绑定回环地址；所有 POST 还要求严格同源的 `http Origin`、回环 Host 和 `application/json`，缺失或跨源请求会在业务处理前拒绝。请求体限 64 KiB。GET 也校验 Host，避免 DNS 重绑定域名读取本地数据。

通过条件：浏览器从同一 `127.0.0.1` 或 `localhost` 主机和端口打开页面。直接脚本客户端需要显式提供匹配 Origin；此守卫是防浏览器 CSRF，不是 API 身份认证，也不能阻止本机恶意进程。

对话 Markdown 的同日写入（含回填）使用数据目录中的 `.store.lock` 跨进程串行化，避免 8792 与直播主循环互相覆盖；锁只保障共同访问同一锁文件的本机进程，不适用于不支持文件锁语义的网络文件系统。

B 站直播流遇到连接中断会在本进程内按 1、2、4…秒退避重连（上限 30 秒）；服务器明确拒绝认证时清空内存 token/host 并跳过本地缓存强制重新握手。程序关闭会停止弹幕源与心跳线程。稳定平台 ID（如 `bilibili:123`）写入情景记忆并优先用于召回；只有未提供 ID 的旧条目才按昵称兼容。

「可用的括号标记」词表现由 `companion/marks.py` 中的映射动态列举，并由 `companion/test_marks.py` 检查每个公开词都能落到表情、姿态或动作映射。

8792 的 ASR 入口按 `config/services.json` 当前服务配置读取模型、设备、语言和计算类型；ASR 未启用或所选 provider 尚不支持时返回明确错误，不会静默启动写死的模型。桌宠 8791 的语音开关不再重复实现一份语音逻辑，而是由主进程转发到 8792 的同一入口；8792 不可达或 ASR 未配置时返回明确错误并回滚按钮状态。

### 桌宠静态服务与 Electron 安全边界

模型页与资源统一由 loopback 同源静态服务提供，优先绑定 `127.0.0.1:8770`，端口冲突时只尝试预设备用端口；Electron 两个窗口始终启用 `webSecurity`。静态资源目录缺失或所有预设端口都绑定失败时启动中止，不再退回 `file://` 或关闭同源策略。静态服务只监听回环地址，仍不是本机进程身份认证。

8791 控制端的所有状态变更路由只接受 `POST`，并要求 `X-Body-Action: 1` 与允许的本地 Origin；普通 GET（包括图片标签简单请求）不会触发变更。桌宠自带 UI 的精确来源（静态服务实际选定的 `127.0.0.1` 预设端口）可对许可的 GET `/state` 与 POST 变更路由预检；只允许 `X-Body-Action`，不响应其它 Origin、方法或请求头。只读状态查询保留 GET。

现在主进程内置一个静态服务，把页面和资源放在同一个源下：

```
/pet/*  →  pet/（renderer + body）
/*      →  资源目录（lib + model）
```

页面 origin 和纹理 origin 一致，`webSecurity: true` 才成立。若服务起不来，Electron 会记录安全启动失败并退出，不会退回 `file://`。模型资源库使用同源相对路径，因此备用端口下也不依赖硬编码 8770。

**所以桌宠可以单独跑，不需要先起 `serve.py`：**

```bash
cd pet && npm install && npm start
```

## 结构

```
companion/          Python 大脑
├── main.py         主循环
├── perceive.py     感知（弹幕/控制台）
├── speak.py        说话层
├── persona.py      人设 + 记忆注入
├── asr.py          语音输入
├── body.py         TTS + 表情下发
├── lingshu.py      灵枢记忆读写
└── providers.py    服务商注册表

pet/                Electron 身体
├── main.js         双窗口管理
└── renderer/
    └── model.js    Live2D 渲染 + 姿态驱动

config/
├── services.json   服务商配置（可提交）
├── hotwords.txt    ASR 热词
└── aliases.json    同音纠错表
```

## 踩过的坑

做这个项目最难的**不是 AI，是让它在桌面上真正活起来**。文档在 [docs/pitfalls.md](docs/pitfalls.md)：

- Live2D 的 509 个参数里，**292 个是物理输出**，直接写会被覆盖
- Cubism 的 `lipSync` 会独占嘴部参数
- `coreModel.update()` 会把没被 motion 驱动的参数**重置回默认**
- Electron 的 `visibilitychange` **检测不到"被遮挡"**
- faster-whisper 的 `hotwords` **对中文专名基本无效**

## 仓库完整性与未实现能力

- 本仓 LICENSE 文件提供 MIT 许可文本。
- `docs/demo.png` 当前不存在，README 不放空白占位截图；待有授权资产和实机画面后再补。
- `pet/renderer/index.html` 与 `app.js` 是旧单窗口遗留文件，现有 Electron 主进程只加载 `model.html` 与 `control.html`；目前保留文件但不参与启动。
- `config/services.json` 中 provider 条目是注册表/界面配置，不代表后端实现。当前 `companion/body.py` 实现两条 TTS 路径：VoxCPM2 HTTP 克隆与 Windows 自带语音（`sapi`，零部署兜底）；`edge_tts` 虽列在选项里但标为“规划中”，合成/探活尚未实现。`vision`、`image`、`control` 也只有部分探测/配置逻辑，没有完整执行链；面板的探测成功不等于该能力已接通。
- VoxCPM2 是**音色克隆**合成，必须有参考音色：把 `whale-voice.wav` 和与它逐字对应的 `whale-voice.txt` 放进 `companion/assets/`（该目录已在 `.gitignore` 里，音色属个人数据不进仓库）。缺这两个文件时合成会失败，`probe_tts()` 会直接报出缺哪个路径。
- Live2D 运行库、Cubism Core 和模型遵从各自许可，本仓不附带也不自动下载；默认模型「大肥鱼」的下载入口见 [4.2 默认模型从哪来](#42-默认模型从哪来)。

## 许可

MIT
