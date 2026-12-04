# Lingshu Companion · QQ 桥看门狗
#
# 一次判定做两件事，顺序固定：**先保 OneBot 端（3001），再保桥**。
# 2026-12-03 实测教训：桥被拉起但 OneBot 没起，她一句话也发不出；
# 反向也不行——两个桥同时在线，同一条私聊会被回两次。
#
# 本脚本自己诊断、自己动手（杀僵尸 / 拉进程），入口 .bat 只是瘦包装。
#
# 输出（也写 %TEMP%\qq_wd_state.txt，供人工排查）：
#   OK            桥活着且连着 OneBot
#   DOWN          没有桥进程（已拉）
#   ZOMBIE        桥没连上 OneBot（已杀并重拉）
#   SNOW_STARTED  OneBot 没起，已拉 SnowLuma
#   SNOW_WAIT     刚拉过，等它起（限流 5 分钟）
#   SNOW_GIVEUP   连续 5 次没起来，停手（多半要扫码登录）
#
# 机器相关路径全在 ops/ops.local.json（不进仓库）；本文件里不写本机绝对路径。
param([switch]$DryRun)

$ErrorActionPreference = 'SilentlyContinue'
$Here = $PSScriptRoot
$Root = Split-Path -Parent $Here

# ---------- 配置 ----------
$cfg = $null
$cfgPath = Join-Path $Here 'ops.local.json'
if (Test-Path $cfgPath) {
  try { $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $cfg = $null }
}
if ($null -eq $cfg) {
  $ex = Join-Path $Here 'ops.local.example.json'
  if (Test-Path $ex) {
    try { $cfg = Get-Content $ex -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $cfg = $null }
  }
}
$port = 3001
if ($cfg -and $cfg.onebotPort) { $port = [int]$cfg.onebotPort }
$python = 'python'
if ($cfg -and $cfg.python) { $python = [string]$cfg.python }
# 配置里允许写 %TEMP% 这种环境变量，展开一次；
# 样例因此不用把某个人的 D 盘路径抄进去。
$logDir = Join-Path $env:TEMP 'lingshu-companion-logs'
if ($cfg -and $cfg.logDir) { $logDir = [Environment]::ExpandEnvironmentVariables([string]$cfg.logDir) }
$snowDir = ''
$snowNode = 'node.exe'
$snowEntry = 'index.mjs'
if ($cfg -and $cfg.snowluma -and $cfg.snowluma.enabled) {
  $snowDir = [Environment]::ExpandEnvironmentVariables([string]$cfg.snowluma.dir)
  if ($cfg.snowluma.node) { $snowNode = [string]$cfg.snowluma.node }
  if ($cfg.snowluma.entry) { $snowEntry = [string]$cfg.snowluma.entry }
}
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }

# ---------- 日志 ----------
function Note($m) {
  $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $m
  $line | Out-File -FilePath (Join-Path $logDir 'watchdog.log') -Append -Encoding utf8
}
function Say($m, $why) {
  Write-Output $m
  # 结论自己也落一份：任务是以 powershell 直接跑的，没有 > 重定向可依赖
  $m | Set-Content -Path (Join-Path $env:TEMP 'qq_wd_state.txt') -Encoding utf8
  if ($m -ne 'OK') { Note ($m + ' ' + $why) }
}

# ---------- 零窗口启动 ----------
function Launch-Bat($lines, $tag) {
  $tmp = Join-Path $env:TEMP ('lingshu_' + $tag + '.bat')
  ($lines -join [Environment]::NewLine) | Set-Content -Path $tmp -Encoding ascii
  if ($DryRun) { Note ('DRYRUN 将执行 ' + $tmp); return }
  # 不用 wscript：实测 wscript 在计划任务上下文里会挂死（隐藏的模态对话框），
  # 任务因此永远停在 Running，什么也没启动。这里用 CreateNoWindow 拿零窗口，
  # 且不等待子进程，拉完就返回。
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $psi.Arguments = '/c "' + $tmp + '"'
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.WorkingDirectory = $env:TEMP
  try {
    [System.Diagnostics.Process]::Start($psi) | Out-Null
  } catch {
    Note ('LAUNCH FAIL ' + $tag + ' ' + $_.Exception.Message)
  }
}
function Start-Bridge {
  # 逐行拼，别在数组字面量里写 'a' + $x + 'b'：
  # PowerShell 会把它们拆成多个元素，生成的 bat 会被折断（实测踩过）。
  $log = Join-Path $logDir 'qq_bridge.out.log'
  $lines = @()
  $lines += '@echo off'
  $lines += ('cd /d "' + $Root + '"')
  $lines += 'set PYTHONUTF8=1'
  $lines += 'set PYTHONIOENCODING=utf-8'
  $lines += ($python + ' -u companion\qq_bridge.py >> "' + $log + '" 2>&1')
  Launch-Bat $lines 'bridge'
  Note ('LAUNCH 桥（cwd=' + $Root + '）')
}
function Start-Snow {
  $log = Join-Path $logDir 'snowluma.out.log'
  $lines = @()
  $lines += '@echo off'
  $lines += ('cd /d "' + $snowDir + '"')
  $lines += ($snowNode + ' ' + $snowEntry + ' >> "' + $log + '" 2>&1')
  Launch-Bat $lines 'snowluma'
  Note ('LAUNCH SnowLuma（cwd=' + $snowDir + '）')
}

# ---------- 第一段：OneBot 端 ----------
if ($snowDir -ne '') {
  $listen = @(netstat -ano | Select-String 'LISTENING' | Select-String (':' + $port))
  $stateFile = Join-Path $env:TEMP ('snow_wd_' + $port + '.txt')
  $lastIso = ''
  $tries = 0
  if (Test-Path $stateFile) {
    $p = (Get-Content $stateFile -Raw).Trim() -split '\|'
    if ($p.Count -ge 2) {
      $lastIso = $p[0]
      if ($p[1] -match '^\d+$') { $tries = [int]$p[1] }
    }
  }
  if ($listen.Count -eq 0) {
    if ($tries -ge 5) {
      Say 'SNOW_GIVEUP' ('连续 ' + $tries + ' 次没起来，可能需扫码')
      exit 0
    }
    $age = 99999
    if ($lastIso) {
      $dt = [datetime]::MinValue
      if ([datetime]::TryParse($lastIso, [ref]$dt)) { $age = ((Get-Date) - $dt).TotalSeconds }
    }
    if ($age -lt 300) {
      Say 'SNOW_WAIT' ('上次启动 ' + [int]$age + ' 秒前')
      exit 0
    }
    ((Get-Date).ToString('o') + '|' + ($tries + 1)) | Set-Content $stateFile -Encoding utf8
    Start-Snow
    Say 'SNOW_STARTED' ('第 ' + ($tries + 1) + ' 次')
    exit 0
  }
  '0|0' | Set-Content $stateFile -Encoding utf8
}

# ---------- 第二段：桥 ----------
$bots = @(Get-CimInstance Win32_Process -Filter "Name='python.exe'" | Where-Object {
    $_.CommandLine -match 'qq_bridge\.py' } | Sort-Object CreationDate)
if ($bots.Count -eq 0) {
  Start-Bridge
  Say 'DOWN' '没有桥进程，已拉'
  exit 0
}
# 多进程就地收敛成「留最老的一个」：两个桥同时在线 = 同一条私聊被回两次。
# 去重只记日志、不改结论，否则外层会再拉一个，杀一个拉一个收不干净。
if ($bots.Count -gt 1) {
  $all = ($bots | ForEach-Object { [int]$_.ProcessId }) -join ','
  $keep = [int]$bots[0].ProcessId
  for ($i = 1; $i -lt $bots.Count; $i++) {
    Stop-Process -Id $bots[$i].ProcessId -Force -ErrorAction SilentlyContinue
  }
  Note ('DEDUPE 多进程 ' + $all + '，已留 ' + $keep)
  $bots = @($bots[0])
}
$pids = @($bots | ForEach-Object { [int]$_.ProcessId })
$live = netstat -ano | Select-String 'ESTABLISHED' | Select-String (':' + $port)
$found = $false
foreach ($l in $live) {
  $parts = ($l.ToString().Trim() -split '\s+')
  if ($parts.Count -lt 4) { continue }
  $lp = 0
  if ([int]::TryParse($parts[-1], [ref]$lp)) {
    if ($pids -contains $lp) { $found = $true; break }
  }
}
if ($found) {
  Say 'OK' ''
  exit 0
}
foreach ($x in $bots) { Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Bridge
Say 'ZOMBIE' '桥没连上 OneBot，已杀并重拉'
