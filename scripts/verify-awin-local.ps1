# Acre Era local verification runner
# Runs the core Awin checks locally without consuming GitHub Actions minutes.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$requiredNodeMajor = 22
$nodeVersion = (& node --version 2>$null)
if (-not $nodeVersion) {
  Write-Error "Node.js is not installed or is not on PATH. Install Node.js 22 LTS, then reopen PowerShell."
  exit 2
}
$nodeMajor = [int](($nodeVersion -replace '^v','').Split('.')[0])
if ($nodeMajor -lt $requiredNodeMajor) {
  Write-Error "Node.js 22 or newer is required. Detected: $nodeVersion"
  exit 2
}
if (-not (Test-Path "package.json")) {
  Write-Error "Run this script from the Acre Era repository root (the folder containing package.json)."
  exit 2
}
if (-not (Test-Path "node_modules")) {
  Write-Error "Dependencies are missing. Run: npm ci --ignore-scripts --no-audit --no-fund"
  exit 2
}

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$receiptDir = Join-Path (Get-Location) "verification-receipts"
New-Item -ItemType Directory -Force -Path $receiptDir | Out-Null
$receiptPath = Join-Path $receiptDir "awin-local-$timestamp.txt"
$results = [System.Collections.Generic.List[string]]::new()
$failed = $false

function Invoke-Check([string]$Label, [string]$Command, [string[]]$Arguments) {
  Write-Host ""
  Write-Host "=== $Label ===" -ForegroundColor Cyan
  "START: $Label" | Out-File -FilePath $receiptPath -Append -Encoding utf8

  # Capture native stdout/stderr to files. PowerShell 5.1 can turn native stderr
  # records into terminating NativeCommandError exceptions when ErrorActionPreference=Stop.
  $runId = [guid]::NewGuid().ToString("N")
  $stdoutPath = Join-Path $env:TEMP "acre-era-$runId.stdout"
  $stderrPath = Join-Path $env:TEMP "acre-era-$runId.stderr"
  $code = 1

  try {
    $commandLine = (@($Command) + $Arguments) -join " "
    $cmdArguments = "/d /s /c `"$commandLine`""
    $process = Start-Process -FilePath $env:ComSpec -ArgumentList $cmdArguments -Wait -PassThru -NoNewWindow -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
    $code = $process.ExitCode

    if (Test-Path $stdoutPath) {
      $stdout = [System.IO.File]::ReadAllText($stdoutPath)
      if ($stdout.Length -gt 0) {
        Write-Host $stdout -NoNewline
        Add-Content -LiteralPath $receiptPath -Value $stdout -Encoding utf8
      }
    }
    if (Test-Path $stderrPath) {
      $stderr = [System.IO.File]::ReadAllText($stderrPath)
      if ($stderr.Length -gt 0) {
        Write-Host $stderr -NoNewline -ForegroundColor DarkYellow
        Add-Content -LiteralPath $receiptPath -Value $stderr -Encoding utf8
      }
    }
  } catch {
    $code = 1
    $failure = "Runner error: $($_.Exception.Message)"
    Write-Host $failure -ForegroundColor Red
    $failure | Out-File -FilePath $receiptPath -Append -Encoding utf8
  } finally {
    Remove-Item -LiteralPath $stdoutPath,$stderrPath -Force -ErrorAction SilentlyContinue
  }

  if ($code -eq 0) {
    Write-Host "PASS: $Label" -ForegroundColor Green
    $script:results.Add("PASS: $Label")
    "PASS: $Label" | Out-File -FilePath $receiptPath -Append -Encoding utf8
  } else {
    Write-Host "FAIL: $Label (exit $code)" -ForegroundColor Red
    $script:results.Add("FAIL: $Label (exit $code)")
    "FAIL: $Label (exit $code)" | Out-File -FilePath $receiptPath -Append -Encoding utf8
    $script:failed = $true
  }
}

@(
  "Acre Era local verification receipt",
  "Timestamp: $(Get-Date -Format o)",
  "Node: $nodeVersion",
  "Repository: $(Get-Location)",
  "Git branch: $(& git branch --show-current 2>$null)",
  "Git HEAD: $(& git rev-parse HEAD 2>$null)",
  "Working tree: $(& git status --short 2>$null)",
  ""
) | Out-File -FilePath $receiptPath -Encoding utf8

Invoke-Check "Awin feed parser tests" "npm" @("run","test:awin-feed")
Invoke-Check "Authorized commerce regression tests" "npm" @("run","test:authorized-commerce")
Invoke-Check "TypeScript typecheck" "npm" @("run","typecheck")

# The build uses a loopback placeholder only; no real database is contacted.
$oldDatabaseUrl = $env:DATABASE_URL
try {
  $env:DATABASE_URL = "postgresql://preview:preview@127.0.0.1:5432/preview"
  Invoke-Check "Next.js production build (isolated placeholder DB)" "npm" @("run","build")
} finally {
  if ($null -eq $oldDatabaseUrl) { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
  else { $env:DATABASE_URL = $oldDatabaseUrl }
}

Write-Host ""
Write-Host "=== SUMMARY ==="
"SUMMARY:" | Out-File -FilePath $receiptPath -Append -Encoding utf8
$results | ForEach-Object {
  Write-Host $_
  $_ | Out-File -FilePath $receiptPath -Append -Encoding utf8
}
if ($failed) {
  Write-Host "Verification failed. Review receipt: $receiptPath" -ForegroundColor Red
  exit 1
}
Write-Host "All local verification checks passed. Receipt: $receiptPath" -ForegroundColor Green
exit 0
