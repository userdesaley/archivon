# Installs, updates or removes Archivon. Open PowerShell with "Run as administrator", go to this folder, and run:
#
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 check
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 install
#
# This script only starts the real installer, which comes with its own Node.js. To read what it does:
# program\server\src\tools\setup\setup-work.js and windows.js

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = if (Test-Path (Join-Path $here 'program')) { Join-Path $here 'program' } else { $here }
$node = Join-Path $root 'node\node.exe'
$setup = Join-Path $root 'server\src\tools\setup\setup.js'
if (-not (Test-Path $node) -or -not (Test-Path $setup)) {
    Write-Host 'The package is not complete. Please unpack the whole ZIP file first, and then run this script from there.'
    exit 1
}
# A ZIP file from the internet marks everything in it. Windows would then ask about each program.
if (Get-Item $node -Stream Zone.Identifier -ErrorAction SilentlyContinue) { Get-ChildItem -Path $root -Recurse -File | Unblock-File }

# A program can not delete itself. The installed copy is therefore removed by a copy of it.
$copy = $null
if ($root -eq $here -and $args -contains 'remove') {
    $copy = Join-Path ([IO.Path]::GetTempPath()) ('archivon-remove-' + [Guid]::NewGuid().ToString('N'))
    Copy-Item $root $copy -Recurse
    $node = Join-Path $copy 'node\node.exe'
    $setup = Join-Path $copy 'server\src\tools\setup\setup.js'
    Set-Location "$env:SystemDrive\"
}
& $node $setup @args
$code = $LASTEXITCODE
if ($copy) { Remove-Item $copy -Recurse -Force -ErrorAction SilentlyContinue }
exit $code
