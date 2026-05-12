$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

$env:CODEX_VIEWER_OPEN = "1"
$env:CODEX_VIEWER_OPEN_PAGE = "connect"

$candidates = @(
  (Join-Path $PSScriptRoot "node.exe"),
  (Join-Path $env:LOCALAPPDATA "OpenAI\Codex\bin\node.exe"),
  "node"
)

$node = $null
foreach ($candidate in $candidates) {
  if ($candidate -eq "node") {
    $command = Get-Command node -ErrorAction SilentlyContinue
    if ($command) {
      $node = $command.Source
      break
    }
  } elseif (Test-Path -LiteralPath $candidate) {
    $node = $candidate
    break
  }
}

if (-not $node) {
  Write-Host "Node.js was not found."
  Write-Host "Install Codex Desktop or Node.js, then run this file again."
  Read-Host "Press Enter to exit"
  exit 1
}

Write-Host "Starting Codex LAN Viewer..."
Write-Host ""
& $node (Join-Path $PSScriptRoot "server.js")

Write-Host ""
Write-Host "Codex LAN Viewer stopped."
Read-Host "Press Enter to exit"
