$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

$steps = @(
  "npm.cmd run lint",
  "npm.cmd run format:check",
  "npm.cmd run typecheck:dashboard",
  "npm.cmd run build:all",
  "npm.cmd test"
)

foreach ($step in $steps) {
  Write-Host "==> $step"
  & cmd /c $step
  if ($LASTEXITCODE -ne 0) {
    throw "Verification failed at: $step (exit $LASTEXITCODE)"
  }
}

Write-Host "All verification steps passed."
