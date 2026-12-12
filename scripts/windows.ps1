param([ValidateSet('build','dev','test')][string]$Action='build')

$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$cache=Join-Path $env:LOCALAPPDATA 'LightMarkBuild'
if(-not (Test-Path -LiteralPath (Join-Path $cache 'cargo\bin\cargo.exe'))){
    $cache=Join-Path $env:USERPROFILE 'AppData\Local\LightMarkBuild'
}
$isolated=Join-Path $cache 'cargo\bin\cargo.exe'
if(Test-Path -LiteralPath $isolated){
    $env:RUSTUP_HOME=Join-Path $cache 'rustup'
    $env:CARGO_HOME=Join-Path $cache 'cargo'
    if(-not $env:CARGO_TARGET_DIR){ $env:CARGO_TARGET_DIR=Join-Path $cache 'desktop-target' }
    $env:Path="$env:CARGO_HOME\bin;C:\msys64\mingw64\bin;$env:Path"
}
if(-not (Get-Command cargo.exe -ErrorAction SilentlyContinue)) {throw 'Install Rust and the native build tools first.'}
if(-not (Test-Path -LiteralPath 'node_modules\.bin\tauri.cmd')){
    npm.cmd ci --no-audit --no-fund
    if($LASTEXITCODE){throw 'npm ci failed'}
}
if($Action -eq 'dev'){
    npm.cmd run desktop
    exit $LASTEXITCODE
}
if($Action -eq 'test'){
    npm.cmd test
    if($LASTEXITCODE){throw 'Unit tests failed'}
    npm.cmd run build
    if($LASTEXITCODE){throw 'Frontend build failed'}
    cargo.exe test --manifest-path src-tauri/Cargo.toml --release --locked --jobs 8
    if($LASTEXITCODE){throw 'Rust tests failed'}
    npm.cmd run test:ui
    exit $LASTEXITCODE
}

$env:CARGO_BUILD_JOBS='8'
npm.cmd run bundle -- --ci
if($LASTEXITCODE){throw 'Tauri build failed'}
$target=if($env:CARGO_TARGET_DIR){$env:CARGO_TARGET_DIR}else{'src-tauri\target'}
$release=Join-Path $target 'release'
$version=(Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
$out=Join-Path (Get-Location) 'release'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$files=@('LightMark.exe')
if(Test-Path -LiteralPath (Join-Path $release 'WebView2Loader.dll')){$files+='WebView2Loader.dll'}
$artifacts=foreach($file in $files){
    $destination=Join-Path $out $file
    Copy-Item -LiteralPath (Join-Path $release $file) -Destination $destination -Force
    $destination
}
$zip=Join-Path $out "LightMark-$version-windows-x64.zip"
Compress-Archive -LiteralPath $artifacts -DestinationPath $zip -Force
Get-FileHash -LiteralPath $zip -Algorithm SHA256 | Format-List Path,Hash


