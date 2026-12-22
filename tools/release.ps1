# Baut das Download-Paket dist\Comparity-Windows.zip.
# Es enthält nur Dateien, die in Git liegen (also nie .env, cache oder gespeicherte Berichte), dazu Exe und Node.js.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..").Path
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'Comparity'
$zip = Join-Path $dist 'Comparity-Windows.zip'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
if (Test-Path $zip) { Remove-Item $zip -Force }

foreach ($f in (git -C $root ls-files)) {
  if ($f -like 'test/*' -or $f -like '.git*') { continue }
  $target = Join-Path $stage $f
  New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
  Copy-Item -LiteralPath (Join-Path $root $f) $target
}
& "$PSScriptRoot\launcher\build.ps1" -Out (Join-Path $stage 'Comparity.exe')

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
$version = & $node -v
New-Item -ItemType Directory -Force "$stage\node" | Out-Null
Copy-Item $node "$stage\node\node.exe"
Invoke-WebRequest "https://raw.githubusercontent.com/nodejs/node/$version/LICENSE" -OutFile "$stage\node\LICENSE" -UseBasicParsing

if (Test-Path "$stage\.env") { throw '.env darf nicht ins Paket!' }
Compress-Archive -Path $stage -DestinationPath $zip
"$zip ({0:N1} MB, Node $version)" -f ((Get-Item $zip).Length / 1MB)
