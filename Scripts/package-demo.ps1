param(
    [Parameter(Mandatory=$true)][string]$EngineRoot,
    [string]$Output = 'Build\WindowsServer'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$uat = Join-Path $EngineRoot 'Engine\Build\BatchFiles\RunUAT.bat'
if (!(Test-Path -LiteralPath $uat)) { throw 'Specify the UE 5.8 installation root.' }
$uat = (Resolve-Path -LiteralPath $uat).Path
Push-Location $root
try {
    if (Test-Path -LiteralPath $Output) { throw 'Choose a new output folder.' }
    if ((node -v) -ne 'v22.14.0') { throw 'Node 22.14.0 required.' }
    if (!(Test-Path 'Platform\node_modules\esbuild')) { throw 'First run npm ci --prefix Platform.' }
    Get-Command go.exe -ErrorAction Stop | Out-Null
    $archive = Join-Path $root ('Build\Cook-' + [guid]::NewGuid().ToString('N'))
    $project = Join-Path $root 'Example\StreamDemo.uproject'
    & (Join-Path $EngineRoot 'Engine\Build\BatchFiles\Build.bat') StreamDemoEditor Win64 Development "-Project=$project" -WaitMutex -NoHotReloadFromIDE -MaxParallelActions=3
    if ($LASTEXITCODE) { throw "UE editor module build failed: $LASTEXITCODE" }
    & $uat BuildCookRun "-project=$project" -noP4 -nocompileeditor -installed -platform=Win64 -clientconfig=Shipping -build -cook -map=/Engine/Maps/Entry -stage -pak -iostore -archive "-archivedirectory=$archive" -unattended -utf8output -nodebuginfo
    if ($LASTEXITCODE) { throw "UE packaging failed: $LASTEXITCODE" }
    node Scripts/stage-windows.cjs "$archive\Windows" "$Output"
    if ($LASTEXITCODE) { throw "Windows packaging failed: $LASTEXITCODE" }
} finally {
    Pop-Location
}
