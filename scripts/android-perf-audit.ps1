# PQ音乐 Android 性能预算审计（启动耗时 / 帧间隔 / 卡顿帧占比 / 内存 PSS）
# 用法：pwsh -File scripts/android-perf-audit.ps1 [-Serial emulator-5554] [-OutputPath docs/perf/latest.json] [-Enforce]
param(
  [string]$Serial = 'emulator-5554',
  [string]$Package = 'com.qiyin.music',
  [string]$OutputPath = '',
  [int]$FrameP95BudgetMs = 24,
  [double]$JankRatioBudget = 0.08,
  [int]$StartupBudgetMs = 2500,
  [int]$PssBudgetMb = 420,
  [switch]$Enforce
)
$ErrorActionPreference = 'Stop'

function Resolve-Adb {
  $candidates = @()
  if ($env:ANDROID_HOME) { $candidates += (Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe') }
  if ($env:ANDROID_SDK_ROOT) { $candidates += (Join-Path $env:ANDROID_SDK_ROOT 'platform-tools\adb.exe') }
  $candidates += 'D:\AndroidDev\platform-tools\adb.exe'
  $candidates += 'D:\AndroidDev\sdk\platform-tools\adb.exe'
  foreach ($c in $candidates) { if (Test-Path -LiteralPath $c) { return $c } }
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw '找不到 adb，请设置 ANDROID_HOME 或确认模拟器工具链路径'
}

$adb = Resolve-Adb
function Adb([string[]]$ArgsList) {
  $out = & $adb -s $Serial @ArgsList 2>&1
  if ($LASTEXITCODE -ne 0 -and $out -match 'error: device') { throw "adb 失败：$($out -join ' ')" }
  return ($out | Out-String)
}

Adb @('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP') | Out-Null
Adb @('shell', 'wm', 'dismiss-keyguard') | Out-Null
# 自动化审计时预先授予危险权限，避免系统权限弹窗遮住应用导致采集不到帧
foreach ($perm in @('android.permission.POST_NOTIFICATIONS', 'android.permission.READ_MEDIA_AUDIO', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE')) {
  try { & $adb -s $Serial shell pm grant $Package $perm 2>&1 | Out-Null } catch { }
}
Adb @('shell', 'am', 'force-stop', $Package) | Out-Null
Start-Sleep -Milliseconds 500
$startOut = Adb @('shell', 'am', 'start', '-W', '-S', '-n', "$Package/.MainActivity")
$startupMs = 0
if ($startOut -match 'TotalTime:\s*(\d+)') { $startupMs = [int]$Matches[1] }
Start-Sleep -Seconds 4

Adb @('shell', 'dumpsys', 'gfxinfo', $Package, 'reset') | Out-Null
# 在首页/我的页做真实滑动（触发列表滚动、动画与图片解码）
$swipes = @(
  @('540', '1750', '540', '650', '240'),
  @('540', '650', '540', '1750', '240'),
  @('540', '1750', '540', '650', '220'),
  @('540', '1750', '540', '650', '220')
)
foreach ($s in $swipes) {
  & $adb -s $Serial shell input swipe @s | Out-Null
  Start-Sleep -Milliseconds 650
}
Start-Sleep -Milliseconds 500

$gfx = Adb @('shell', 'dumpsys', 'gfxinfo', $Package, 'framestats')
$durations = New-Object System.Collections.Generic.List[double]
$inData = $false
$intendedIdx = -1
$completedIdx = -1
foreach ($line in ($gfx -split "`r?`n")) {
  if ($line -match '^---PROFILEDATA---') {
    if (-not $inData) { $inData = $true; continue } else { break }
  }
  if (-not $inData) { continue }
  if ($line -match '^\s*Flags,') {
    $header = @($line.Trim().TrimEnd(',') -split ',')
    for ($hi = 0; $hi -lt $header.Count; $hi++) {
      if ($header[$hi] -eq 'IntendedVsync') { $intendedIdx = $hi }
      elseif ($header[$hi] -eq 'FrameCompleted') { $completedIdx = $hi }
    }
    continue
  }
  if ($line -notmatch ',') { continue }
  if ($intendedIdx -lt 0 -or $completedIdx -lt 0) { continue }
  $cols = $line.Split(',')
  if ($cols.Length -le [Math]::Max($intendedIdx, $completedIdx)) { continue }
  try {
    $intended = [double]$cols[$intendedIdx]
    $completed = [double]$cols[$completedIdx]
    if ($intended -le 0 -or $completed -le 0) { continue }
    $ms = ($completed - $intended) / 1000000.0
    if ($ms -gt 0 -and $ms -lt 1000) { $durations.Add([Math]::Round($ms, 2)) }
  } catch { }
}
$sorted = $durations | Sort-Object
$samples = $sorted.Count
function Pct([double]$p) {
  if ($samples -eq 0) { return 0 }
  $idx = [Math]::Min($samples - 1, [Math]::Max(0, [Math]::Ceiling(($p / 100.0) * $samples) - 1))
  return [double]$sorted[$idx]
}
$jankCount = @($sorted | Where-Object { $_ -gt 33.34 }).Count
$frameP95 = if ($samples) { [Math]::Round((Pct 95), 2) } else { 0 }
$frameP50 = if ($samples) { [Math]::Round((Pct 50), 2) } else { 0 }
$jankRatio = if ($samples) { [Math]::Round($jankCount / $samples, 4) } else { 0 }

$mem = Adb @('shell', 'dumpsys', 'meminfo', $Package)
$pssKb = 0
if ($mem -match '(?m)^\s*TOTAL(?:\s+PSS:)?\s+(\d+)') { $pssKb = [int]$Matches[1] }
elseif ($mem -match 'TOTAL PSS:\s+(\d+)') { $pssKb = [int]$Matches[1] }
$pssMb = [Math]::Round($pssKb / 1024.0, 1)

$version = ''
$pkgInfo = Adb @('shell', 'dumpsys', 'package', $Package)
if ($pkgInfo -match 'versionName=([^\s]+)') { $version = $Matches[1] }
if ($pkgInfo -match 'versionCode=(\d+)') { $version = "$version ($($Matches[1]))" }

$violations = @()
if ($samples -gt 0 -and $frameP95 -gt $FrameP95BudgetMs) { $violations += "帧间隔 p95 ${frameP95}ms > 预算 ${FrameP95BudgetMs}ms" }
if ($samples -gt 0 -and $jankRatio -gt $JankRatioBudget) { $violations += "卡顿帧占比 $([Math]::Round($jankRatio * 100, 1))% > 预算 $([Math]::Round($JankRatioBudget * 100, 1))%" }
if ($startupMs -gt $StartupBudgetMs) { $violations += "冷启动 ${startupMs}ms > 预算 ${StartupBudgetMs}ms" }
if ($pssKb -gt 0 -and $pssMb -gt $PssBudgetMb) { $violations += "内存 PSS ${pssMb}MB > 预算 ${PssBudgetMb}MB" }

$report = [ordered]@{
  auditedAt = (Get-Date).ToString('o')
  device = $Serial
  appVersion = $version
  metrics = [ordered]@{
    startupMs = $startupMs
    frameSamples = $samples
    frameP50Ms = $frameP50
    frameP95Ms = $frameP95
    jankFrames = $jankCount
    jankRatio = $jankRatio
    pssMb = $pssMb
  }
  budgets = [ordered]@{
    frameP95Ms = $FrameP95BudgetMs
    jankRatio = $JankRatioBudget
    startupMs = $StartupBudgetMs
    pssMb = $PssBudgetMb
  }
  pass = ($violations.Count -eq 0)
  violations = $violations
}
$json = $report | ConvertTo-Json -Depth 6
if ($OutputPath) {
  $dir = Split-Path -Parent $OutputPath
  if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Set-Content -LiteralPath $OutputPath -Value $json -Encoding utf8
}
Write-Output $json
if ($Enforce -and $violations.Count -gt 0) { exit 1 }
