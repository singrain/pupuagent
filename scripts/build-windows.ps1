# Run from a Windows x64 checkout with Flutter, Visual Studio and Node installed.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$previousServer = $env:PUPU_TEST_SERVER
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    $node = (Get-Command node.exe).Source
    $version = & $node -p "process.platform + '/' + process.arch + '/' + process.version"
    if ($version -ne 'win32/x64/v24.14.0') { throw "Expected Windows x64 Node 24.14.0, found $version" }
    & nuget.exe install Microsoft.Web.WebView2 -Version 1.0.2903.40 -NonInteractive -ExcludeVersion -OutputDirectory build/windows-packages -Source https://api.nuget.org/v3/index.json
    if ($LASTEXITCODE) { throw 'WebView2 SDK restore failed' }
    & flutter.bat pub get
    if ($LASTEXITCODE) { throw 'Flutter dependencies failed' }
    & flutter.bat build windows --release --no-pub
    if ($LASTEXITCODE) { throw 'Flutter build failed' }

    $bundle = (Resolve-Path 'build/windows/x64/runner/Release').Path
    $runtime = Join-Path $bundle 'runtime'
    $backend = Join-Path $runtime 'harness'
    if (Test-Path $runtime) {
        # Do not merge an old runtime tree into a new bundle.
        Move-Item -LiteralPath $runtime -Destination (Join-Path 'build' ('old-runtime-' + [guid]::NewGuid()))
    }
    New-Item -ItemType Directory -Path $backend -Force | Out-Null
    Copy-Item -LiteralPath $node -Destination $runtime
    $tunnel = Join-Path $runtime 'cloudflared.exe'
    $url = 'https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-windows-amd64.exe'
    Invoke-WebRequest $url -OutFile $tunnel
    if ((Get-FileHash $tunnel -Algorithm SHA256).Hash -ne '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264') {
        throw 'Tunnel digest mismatch'
    }
    # Package only versioned sources, never the builder's installed modules or local settings.
    & $node scripts/stage-windows.mjs $backend
    if ($LASTEXITCODE) { throw 'Staging failed' }
    & npm.cmd ci --prefix $backend --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Runtime dependencies failed' }
    $env:PUPU_TEST_SERVER = Join-Path $backend 'server.mjs'
    & (Join-Path $runtime 'node.exe') --test harness/test/windows-host.test.mjs
    if ($LASTEXITCODE) { throw 'Bundled chat test failed' }
    $versionLine = Select-String -Path pubspec.yaml -Pattern '^version:\s+(\S+)'
    $appVersion = $versionLine.Matches[0].Groups[1].Value
    Copy-Item scripts/windows-release.mjs $bundle
    foreach ($action in 'install','rollback') {
        @(
            '@echo off'
            'setlocal DisableDelayedExpansion'
            'cd /d "%~dp0" || exit /b 1'
            ('".\runtime\node.exe" ".\windows-release.mjs" ' + $action)
            'if errorlevel 1 (if not defined PUPU_INSTALL_TEST pause & exit /b 1)'
            'if defined PUPU_INSTALL_TEST exit /b 0'
            'start "" explorer.exe "%LOCALAPPDATA%\Programs\Pupu"'
        ) | Set-Content -Encoding ascii (Join-Path $bundle "$action.cmd")
    }
    & $node (Join-Path $bundle 'windows-release.mjs') seal $appVersion
    if ($LASTEXITCODE) { throw 'Release manifest failed' }
    $outputDir = New-Item -ItemType Directory -Force -Path build/windows-download
    $archive = Join-Path $outputDir.FullName "Pupu-Windows-x64-$appVersion.zip"
    # Keep non-ASCII checkout paths out of tar's command-line arguments.
    $relativeArchive = Join-Path (Resolve-Path -LiteralPath $outputDir.FullName -Relative) (Split-Path -Leaf $archive)
    & tar.exe -a -cf $relativeArchive -C (Resolve-Path -LiteralPath $bundle -Relative) .
    if ($LASTEXITCODE) { throw 'Release archive failed' }
    $check = Join-Path $outputDir.FullName ([guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $check | Out-Null
    try {
        & tar.exe -xf $relativeArchive -C (Resolve-Path -LiteralPath $check -Relative)
        if ($LASTEXITCODE) { throw 'Release extraction failed' }
        & $node (Join-Path $check 'windows-release.mjs') verify $appVersion
        if ($LASTEXITCODE) { throw 'Extracted release verification failed' }
    } finally {
        Remove-Item -LiteralPath $check -Recurse -Force
    }
    (Get-FileHash $archive -Algorithm SHA256).Hash | Set-Content -Encoding ascii "$archive.sha256"
    if ($env:GITHUB_OUTPUT) {
        "archive=$archive" >> $env:GITHUB_OUTPUT
        "version=$appVersion" >> $env:GITHUB_OUTPUT
    }
    Write-Host "Ready: $archive"
} finally {
    $env:PUPU_TEST_SERVER = $previousServer
    Pop-Location
}
