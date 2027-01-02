# Run with pwsh on a fresh GitHub-hosted Windows runner. No router required.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows -or -not [Environment]::Is64BitProcess -or
    $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This test requires a disposable GitHub-hosted Windows x64 runner.'
}

$out = Join-Path $PSScriptRoot '..\out'
$setup = (Resolve-Path -LiteralPath "$out\Mango-Router-Setup-0.2.1-x64.exe").Path
$expected = (Get-FileHash -LiteralPath "$out\Mango-Router.exe" -Algorithm SHA256).Hash
$folder = Join-Path $env:LOCALAPPDATA 'Programs\Mango Router'
$app = Join-Path $folder 'Mango-Router.exe'
$uninstaller = Join-Path $folder 'Uninstall.exe'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MangoRouter'
$startLink = Join-Path ([Environment]::GetFolderPath('Programs', 'DoNotVerify')) 'Mango Router.lnk'
$desktopLink = Join-Path ([Environment]::GetFolderPath('DesktopDirectory', 'DoNotVerify')) 'Mango Router.lnk'
$sentinel = Join-Path $folder 'keep-me.txt'

foreach ($path in $folder, $key, $startLink, $desktopLink) {
    if (Test-Path -LiteralPath $path) { throw "Refusing to touch an existing installation or shortcut at $path" }
}

function Invoke-CheckedProcess([string]$Executable, [string]$Argument) {
    $process = Start-Process -FilePath $Executable -ArgumentList $Argument -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "$Executable $Argument exited with code $($process.ExitCode)" }
}

function Test-Installation {
    if ((Get-FileHash -LiteralPath $app -Algorithm SHA256).Hash -ne $expected) {
        throw 'The installed application differs from the build artifact.'
    }
    foreach ($path in $uninstaller, $startLink, "$folder\Mango-Router.ico") {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing $path" }
    }
    $shell = New-Object -ComObject WScript.Shell
    if ($shell.CreateShortcut($startLink).TargetPath -ne $app) { throw 'Incorrect Start menu target.' }
    if (Test-Path -LiteralPath $desktopLink) { throw 'Unexpected desktop shortcut during silent setup.' }
    $entry = Get-ItemProperty -LiteralPath $key
    if ($entry.DisplayName -ne 'Mango Router' -or $entry.DisplayVersion -ne '0.2.1 Preview' -or
        $entry.InstallLocation -ne $folder -or $entry.UninstallString -ne ('"{0}"' -f $uninstaller) -or
        $entry.QuietUninstallString -ne ('"{0}" /S' -f $uninstaller)) {
        throw 'Incorrect per-user uninstall registration.'
    }
    Invoke-CheckedProcess $app '--self-test'
}

Invoke-CheckedProcess $setup '/S'
Test-Installation
[IO.File]::WriteAllText($sentinel, 'Preserve this file')
Set-ItemProperty -LiteralPath $key -Name DisplayVersion -Value '0.2.0 Preview'
Invoke-CheckedProcess $setup '/S'
Test-Installation

# NSIS may start a temporary copy of the uninstaller before its launcher exits.
Invoke-CheckedProcess $uninstaller '/S'
$deadline = [DateTime]::UtcNow.AddSeconds(30)
foreach ($path in $key, $app, $uninstaller, $startLink, $desktopLink, "$folder\Mango-Router.ico") {
    while (Test-Path -LiteralPath $path) {
        if ([DateTime]::UtcNow -gt $deadline) { throw "Uninstall left $path behind" }
        Start-Sleep -Milliseconds 200
    }
}
if ([IO.File]::ReadAllText($sentinel) -ne 'Preserve this file') { throw 'User file changed.' }
[IO.File]::Delete($sentinel)
[IO.Directory]::Delete($folder)
Write-Host 'Silent install, payload, shortcuts, self-test, upgrade and uninstall passed.'
