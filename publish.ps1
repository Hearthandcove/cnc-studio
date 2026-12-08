# Publish CNC Studio Lite to GitHub Pages
#
#   .\publish.ps1 -Name "Your Name" -Email "you@example.com"
#
# Run once, from a new PowerShell window (so `gh` is on PATH).

param(
  [string]$Repo = "cnc-studio",
  [string]$Name = "",
  [string]$Email = ""
)

# Native tools write to stderr; keep that from aborting the script.
$ErrorActionPreference = "Continue"
Set-Location $PSScriptRoot

function Stop-Here($msg) {
  Write-Host ""
  Write-Host "  $msg" -ForegroundColor Red
  Write-Host ""
  exit 1
}

if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
  Stop-Here "GitHub CLI not found. Open a NEW PowerShell window and try again."
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Stop-Here "git not found. Open a NEW PowerShell window and try again."
}

$null = gh auth status 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "  Not signed in to GitHub yet." -ForegroundColor Yellow
  Write-Host "  1. Create an account at https://github.com/signup"
  Write-Host "  2. In this window run:  gh auth login"
  Write-Host "     (GitHub.com -> HTTPS -> Login with a web browser)"
  Write-Host "  3. Run this script again, with your name and email:"
  Write-Host "     .\publish.ps1 -Name `"Your Name`" -Email `"you@example.com`""
  Write-Host ""
  exit 1
}

if (-not (Test-Path ".git")) {
  if (-not $Name -or -not $Email) {
    Stop-Here "First run needs your name and email: .\publish.ps1 -Name `"Your Name`" -Email `"you@example.com`""
  }
  Write-Host "Initialising the repository..."
  git init -b main | Out-Null
  git config user.name $Name
  git config user.email $Email
  git add .
  git commit -m "CNC Studio Lite" | Out-Null
}

git add -A
if (git status --porcelain) {
  git commit -m "Update" | Out-Null
}

$owner = (gh api user --jq ".login" 2>&1 | Select-Object -Last 1)
if (-not $owner) { Stop-Here "Could not read your GitHub login. Run: gh auth status" }

Write-Host "Creating or updating github.com/$owner/$Repo ..."
$null = gh auth setup-git 2>&1
$null = gh repo view "$owner/$Repo" 2>&1
if ($LASTEXITCODE -eq 0) {
  git remote remove origin 2>$null
  git remote add origin "https://github.com/$owner/$Repo.git"
  git push -u origin main
  if ($LASTEXITCODE -ne 0) { Stop-Here "Push failed. Run: gh auth setup-git, then try again." }
} else {
  gh repo create $Repo --public --source=. --push --description "Offline 2.5D CAM for the Genmitsu 3018-MX3"
}

Write-Host "Turning on GitHub Pages..."
$null = gh api -X POST "repos/$owner/$Repo/pages" -f "source[branch]=main" -f "source[path]=/" 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-Host "  Could not enable Pages automatically (it may already be on)." -ForegroundColor Yellow
  Write-Host "  Open https://github.com/$owner/$Repo/settings/pages and choose main / root."
}

$url = "https://$owner.github.io/$Repo/"
Write-Host ""
Write-Host "  Published (the first build takes a minute):" -ForegroundColor Green
Write-Host "  $url" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Shorten it with https://tinyurl.com or https://is.gd"
Write-Host "  Web Serial needs Chrome/Edge; it asks for the port again on the new origin."
Write-Host ""
