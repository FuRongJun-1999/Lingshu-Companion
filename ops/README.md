# ops · 本机运维脚本

这个目录放**跑起来需要、但跟代码逻辑无关**的运维脚本：看门狗、本机配置样例。

## 为什么不放仓库根目录

脚本里有本机路径（SnowLuma 装在哪、日志写到哪）。这个仓库是公开的，所以：

- **脚本本身**只写相对路径，靠 `$PSScriptRoot` 自己定位；
- **机器相关的东西**（端口、日志目录、python、SnowLuma 目录）全在 `ops.local.json`，
  那个文件**不进仓库**，样例见 `ops.local.example.json`。

## 文件

| 文件 | 作用 |
|---|---|
| `qq_bridge_watchdog.ps1` | 看门狗全部逻辑：先保 OneBot(3001)，再保桥 |
| `qq_bridge_watchdog.bat` | 手工排查用入口（计划任务现在直接调 .ps1） |
| `ops.local.example.json` | 本机配置样例，复制成 `ops.local.json` 后改 |

## 看门狗做什么

每 3 分钟一次，顺序固定——**先保 OneBot 端，再保桥**：

```
3001 端口在听吗？
  不在 → 拉起 SnowLuma（限流 5 分钟一次；连续 5 次失败就停手，多半要扫码）
  在   → 计数器归零
      ↓
桥进程在吗？
  没有 → 拉一个
  多个 → 留最老的，杀其余（两个桥同时在线 = 同一条私聊回两次）
  没连上 3001 → 杀僵尸并重拉
  连着 → OK
```

输出：`OK` / `DOWN` / `ZOMBIE` / `SNOW_STARTED` / `SNOW_WAIT` / `SNOW_GIVEUP`。
每次都会写 `%TEMP%\qq_wd_state.txt`，非 OK 还会写 `logDir/watchdog.log`。

## 路径怎么填

\`ops.local.example.json\` 里的路径用**中性写法**，不抄某个人的盘：

- \`logDir\` 缺省就是 \`%TEMP%\lingshu-companion-logs\`，不填也行；
- \`snowluma.dir\` 填你本机 SnowLuma 的 app 目录，没有就先把 \`enabled\` 关掉。

段里可以写 \`%TEMP%\` 这类环境变量，脚本会展开一次。

公开面不许出现本机具体路径，由 \`python scripts/check_local_paths.py\` 管着——
它只认作者本机的痕迹（\`D:\2_ai\`、\`C:\Users\<名>\`、\`E:\\`），，path-ok
（这一行要举例，行尾带 path-ok 豁免。）
通用的 \`D:/program/\` 这类放行。

## 注册计划任务

```
schtasks /create /tn "LingshuQQ-Watchdog" ^
  /tr "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"<repo>\ops\qq_bridge_watchdog.ps1\"" ^
  /sc minute /mo 3 /f
```

## 五个必须记住的坑（都是实测踩出来的）

**一、`.ps1` 必须带 UTF-8 BOM。**
Windows PowerShell 5.1 读无 BOM 的 `.ps1` 会按 GBK 解，中文注释直接解析崩，
而看门狗崩掉是**静默的**：输出为空 → 没人知道 → 桥该拉没拉。

**二、`.bat` 里不能写中文注释。**
cmd 按 GBK 读 `.bat`，UTF-8 中文的字节会把 `rem` 行拆断，后半截被当成命令执行。

**三、不要在计划任务里用 wscript。**
实测：`wscript.exe` 作为任务动作会**永远挂在 Running**、什么也不做（多半是弹了个看不见的
模态框）。同一个任务换成 `powershell.exe -File` 立刻正常。启动子进程改用
`ProcessStartInfo` + `CreateNoWindow`，同样零窗口。

**四、别在 PowerShell 数组字面量里写 `'a' + $x + 'b'`。**
它会被拆成多个元素，生成的 bat 被折断成多行，命令再也跑不起来。逐行 `+=` 拼。

**五、多进程必须就地收敛。**
看门狗发现两个桥时只留最老的、杀其余，**且不改输出**——若这时报 ZOMBIE，外层会再拉一个，
杀一个拉一个永远收不干净。

## 排障

```
powershell -File ops\qq_bridge_watchdog.ps1 -DryRun   # 只判定，不启动
Get-Content (Join-Path $env:TEMP 'qq_wd_state.txt')   # 上一轮结论
Get-Content <logDir>\watchdog.log -Tail 20
```
