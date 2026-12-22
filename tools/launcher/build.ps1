# Baut Comparity.exe (nutzt den C#-Compiler von Windows, keine Installation nötig).
param([string]$Out = (Join-Path (Resolve-Path "$PSScriptRoot\..\..") 'Comparity.exe'))
$csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /target:exe /codepage:65001 /out:"$Out" "$PSScriptRoot\Comparity.cs"
if ($LASTEXITCODE -ne 0) { throw "Comparity.exe konnte nicht gebaut werden." }
