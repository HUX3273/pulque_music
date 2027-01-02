# PQ音乐 Android 发布脚本（单入口）
# 环境变量（不要把凭据写入仓库）：
#   PQ_WEBDAV_BASE   例：https://your-webdav-host/
#   PQ_WEBDAV_AUTH   Basic 认证 user:password
#   PQ_GITHUB_PUSH   1=发布后 git push origin main（可选）
# 用法：pwsh -File scripts/release-android.ps1 -Version 1.9.0 -VersionCode 61 -NotesFile docs/release-notes/1.9.0.txt
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [Parameter(Mandatory = $true)][int]$VersionCode,
  [string]$NotesFile = '',
  [string]$NpmCmd = 'npm',
  [string]$GradleWrapper = '.\android\gradlew.bat',
  [string]$UpdatesDir = 'Qiyin/updates',
  [string]$ApkName = 'qiyin-android-latest.apk',
  [string]$ManifestName = 'android-latest.json',
  [switch]$SkipBuild,
  [switch]$SkipUpload,
  [switch]$SkipTests
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
  if (-not (Test-Path -LiteralPath $NotesFile)) { throw "找不到发布说明文件：$NotesFile" }
  $notes = (Get-Content -LiteralPath $NotesFile -Raw).Trim()
  & $NpmCmd run version:check
  if ($LASTEXITCODE -ne 0) { throw '版本一致性检查失败' }
  $currentVersion = (Get-Content package.json -Raw | ConvertFrom-Json).version
  if ($currentVersion -ne $Version) {
    throw "当前 package.json 版本=$currentVersion 与发布版本=$Version 不一致，请先执行 npm run version:set -- $Version $VersionCode"
  }
  if (-not $SkipTests) {
    & $NpmCmd run check:static; if ($LASTEXITCODE -ne 0) { throw '静态检查失败' }
    & $NpmCmd run typecheck; if ($LASTEXITCODE -ne 0) { throw 'typecheck 失败' }
    & $NpmCmd test; if ($LASTEXITCODE -ne 0) { throw '单元/属性测试失败' }
  }
  if (-not $SkipBuild) {
    & $NpmCmd run cap:sync; if ($LASTEXITCODE -ne 0) { throw '移动端 Web 构建/cap sync 失败' }
    Push-Location (Join-Path $root 'android')
    try {
      & $GradleWrapper assembleRelease --console=plain
      if ($LASTEXITCODE -ne 0) { throw 'Gradle assembleRelease 失败' }
    } finally { Pop-Location }
  }
  $apk = Join-Path $root 'android/app/build/outputs/apk/release/app-release.apk'
  if (-not (Test-Path -LiteralPath $apk)) { throw "找不到 APK：$apk" }
  $fi = Get-Item -LiteralPath $apk
  $sha = (Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash.ToLowerInvariant()
  $manifest = [ordered]@{
    versionName = $Version
    sha256 = $sha
    size = $fi.Length
    versionCode = $VersionCode
    notes = $notes
    apk = "$UpdatesDir/$ApkName"
  } | ConvertTo-Json -Depth 5
  $manifestPath = Join-Path ([System.IO.Path]::GetTempPath()) "pq-android-latest-$Version.json"
  Set-Content -LiteralPath $manifestPath -Value $manifest -Encoding utf8
  Write-Host "APK: $apk ($($fi.Length) bytes, sha256 $sha)"
  if (-not $SkipUpload) {
    $base = $env:PQ_WEBDAV_BASE
    $auth = $env:PQ_WEBDAV_AUTH
    if (-not $base -or -not $auth) { throw '缺少环境变量 PQ_WEBDAV_BASE / PQ_WEBDAV_AUTH' }
    $base = $base.TrimEnd('/')
    $apkUrl = "$base/$UpdatesDir/$ApkName"
    $manifestUrl = "$base/$UpdatesDir/$ManifestName"
    & curl.exe -sS -u $auth -X PUT -H 'Content-Type: application/vnd.android.package-archive' --data-binary "@$apk" $apkUrl -w "APK HTTP %{http_code}`n"
    if ($LASTEXITCODE -ne 0) { throw 'APK 上传失败' }
    & curl.exe -sS -u $auth -X PUT -H 'Content-Type: application/json; charset=utf-8' --data-binary "@$manifestPath" $manifestUrl -w "JSON HTTP %{http_code}`n"
    if ($LASTEXITCODE -ne 0) { throw '更新清单上传失败' }
    $readback = Join-Path ([System.IO.Path]::GetTempPath()) "pq-readback-$Version.apk"
    & curl.exe -sS -u $auth -o $readback $apkUrl
    $readSha = (Get-FileHash -LiteralPath $readback -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($readSha -ne $sha) { throw "回读 APK 哈希不一致：$readSha != $sha" }
    $remoteManifest = & curl.exe -sS -u $auth $manifestUrl
    $parsed = $remoteManifest | ConvertFrom-Json
    if ($parsed.versionName -ne $Version -or $parsed.sha256 -ne $sha) { throw '回读更新清单校验失败' }
    Write-Host "WebDAV 回读校验通过：$Version / $sha"
  }
  if ($env:PQ_GITHUB_PUSH -eq '1') {
    git push origin main
    if ($LASTEXITCODE -ne 0) { throw 'git push 失败' }
  }
} finally {
  Pop-Location
}
