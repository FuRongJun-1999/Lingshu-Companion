# 工作区索引

本索引按仓库顶层职责维护。新增顶层目录或根级文件时同步更新。

## 顶层目录

| 路径 | 职责 | 入口 |
|---|---|---|
| companion/ | Python 大脑：直播、LLM、记忆、语音、配置面板与对话页 | companion/main.py、companion/start_all.py |
| pet/ | Electron 桌宠与 Live2D 身体库 | pet/main.js、pet/body/index.js |
| config/ | 可提交的服务商与别名配置 | config/services.json、config/aliases.json |
| bridge/ | 桌宠本地 HTTP bridge 与契约测试 | bridge/bridge-server.mjs、bridge/test-bridge.mjs |
| docs/ | 项目说明、踩坑记录和设计文档 | docs/pitfalls.md |

## 根级文件

| 文件 | 职责 |
|---|---|
| README.md | 安装、配置、启动、端口与安全边界 |
| requirements.txt | Python 依赖 |
| 启动.bat | Windows 启动入口 |
| config.local.example.json | 本地配置模板（不得填入真实凭据） |
| LICENSE | 项目许可证 |
| .gitignore | 忽略本地配置、运行数据与依赖产物 |
