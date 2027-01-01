param(
  [Parameter(Mandatory = $false)]
  [string]$OutputPath = "D:\AndroidDev\qa-screen.png",
  [string]$Serial = ""
)

# ADB 真实帧缓冲截图验收脚本（避免 CDP Page.captureScreenshot 在全屏播放器合成层把文字截成 1/dpr 细线的伪影）
$ErrorActionPreference = "Stop"
$adb = $env:PQ_ADB
if (-not $adb -or -not (Test-Path -LiteralPath $adb)) {
  $candidates = @(
    "D:\AndroidDev\android-sdk\platform-tools\adb.exe",
    "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
  )
  $adb = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $adb) { throw "未找到 adb，请设置 PQ_ADB 环境变量或安装 Android SDK platform-tools。" }

if (-not $Serial) {
  $lines = & $adb devices | Select-Object -Skip 1 | Where-Object { $_ -match "^\S+\s+device$" }
  $Serial = ($lines | ForEach-Object { ($_ -split "\s+")[0] } | Select-Object -First 1)
}
if (-not $Serial) { throw "未发现在线设备/模拟器。" }

$remote = "/sdcard/pq-qa-screen.png"
& $adb -s $Serial shell screencap -p $remote | Out-Null
$dir = Split-Path -Parent $OutputPath
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
& $adb -s $Serial pull $remote $OutputPath | Out-Null
if (-not (Test-Path -LiteralPath $OutputPath)) { throw "截图拉取失败：$OutputPath" }

$bytes = [System.IO.File]::ReadAllBytes($OutputPath)
if ($bytes.Length -lt 8 -or $bytes[0] -ne 0x89 -or $bytes[1] -ne 0x50 -or $bytes[2] -ne 0x4E -or $bytes[3] -ne 0x47) {
  throw "输出文件不是有效 PNG：$OutputPath"
}
$width = [System.BitConverter]::ToUInt32(($bytes[19..16]), 0)
$height = [System.BitConverter]::ToUInt32(($bytes[23..20]), 0)
Write-Output "Saved ADB framebuffer screenshot: $OutputPath (${width}x${height}, $($bytes.Length) bytes)"
