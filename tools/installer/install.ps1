param([string]$Version, [string]$Digest, [string]$Origin, [switch]$UseLite)
$options = @()
if ($UseLite -or ($args.Count -eq 1 -and $args[0] -eq '--use-lite')) { $options = @('--use-lite') }
elseif ($args.Count -gt 0) { throw 'Expected --use-lite' }
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
  throw "Conduit doesn't run on $env:OS $env:PROCESSOR_ARCHITECTURE yet"
}
if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.-]+)?$' -or !$Origin) { throw 'Supply an exact version, SHA-256 and Cloud origin.' }
$base = $env:CONDUIT_LITE_DOWNLOAD
if (!$base) { $base = "https://github.com/nima-karami/conduit/releases/download/v$Version" }
$prefix = $env:CONDUIT_LITE_PREFIX
if (!$prefix) { $prefix = Join-Path $env:LOCALAPPDATA 'ConduitLite' }
$work = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString()))
try {
  $bundle = Join-Path $work 'bundle.tar.gz'
  Invoke-WebRequest "$base/conduit-lite-$Version-win32-x64.tar.gz" -OutFile $bundle -UseBasicParsing
  # Not Get-FileHash: Windows PowerShell lacks it when a program that PowerShell 7 opened starts it.
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($bundle)
  try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') } finally { $stream.Dispose() }
  if ($hash -ne $Digest) { throw 'SHA-256 mismatch' }
  & "$env:SystemRoot\System32\tar.exe" -xzf $bundle -C $work
  if ($LASTEXITCODE) { throw 'Cannot extract installer' }
  & "$work\runtime\node.exe" "$work\install.js" $prefix $Origin $Version $Digest.ToLowerInvariant() @options
  if ($LASTEXITCODE -eq 78) { exit 78 }
  if ($LASTEXITCODE) { throw 'Conduit installation failed' }
  $path = [Environment]::GetEnvironmentVariable('Path','User')
  if (!$env:CONDUIT_LITE_PREFIX -and ($path -split ';') -notcontains "$prefix\bin") {
    [Environment]::SetEnvironmentVariable('Path', "$prefix\bin;$path", 'User')
    [IO.File]::WriteAllText((Join-Path $prefix 'share\conduit-lite\windows-path'), "$prefix\bin")
  }
} finally { Remove-Item -LiteralPath $work -Recurse -Force }
