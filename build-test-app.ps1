# Builds the Sojona test app (an Android APK) in the Expo cloud and prints a link to install it.
# Run on James's PC from the repository folder:
#     powershell -ExecutionPolicy Bypass -File .\build-test-app.ps1
#
# What it does, in order:
#   1. Gets the latest code and installs the app's packages.
#   2. Updates the database and the alert sender (skipped with a warning if that fails).
#   3. Copies the app's PUBLIC server settings (EXPO_PUBLIC_* from apps\mobile\.env.local) to Expo,
#      so the cloud build can reach Sojona's server. These are public by design (they ship inside
#      every copy of the app). Nothing secret is read or printed.
#   4. Starts the build. When it finishes (about 15-30 minutes) it prints a link and a QR code:
#      open the link on an Android phone to install, and share the same link with testers.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host "1/4 Getting the latest code..." -ForegroundColor Cyan
git checkout -- apps/mobile/app.json 2>$null
git checkout main
git pull
Set-Location "$root\apps\mobile"
npm ci

Write-Host "2/4 Updating the database and the alert sender..." -ForegroundColor Cyan
Set-Location $root
try {
  npx.cmd supabase db push --remote --yes
  npx.cmd supabase functions deploy push-send --no-verify-jwt
} catch {
  Write-Host "Database update skipped: $($_.Exception.Message). The app still builds." -ForegroundColor Yellow
}

Write-Host "3/4 Sending the app's public server settings to Expo..." -ForegroundColor Cyan
Set-Location "$root\apps\mobile"
$envFile = if (Test-Path ".env.local") { ".env.local" } elseif (Test-Path ".env") { ".env" } else { $null }
if (-not $envFile) { throw "apps\mobile\.env.local is missing, so the app would not know Sojona's server." }
$count = 0
foreach ($line in Get-Content $envFile) {
  if ($line -match '^\s*(EXPO_PUBLIC_[A-Z0-9_]+)\s*=\s*(.+?)\s*$') {
    $name = $Matches[1]; $value = $Matches[2].Trim('"').Trim("'")
    foreach ($envName in @("preview", "production", "development")) {
      npx.cmd eas-cli@latest env:create --name $name --value $value --visibility plaintext --environment $envName --force --non-interactive | Out-Null
    }
    Write-Host "   $name sent"
    $count++
  }
}
if ($count -eq 0) { throw "No EXPO_PUBLIC_ settings found in $envFile." }

Write-Host "4/4 Building the Android test app in the Expo cloud (15-30 minutes)..." -ForegroundColor Cyan
Write-Host "   If it asks to generate a new Android Keystore, press Y and Enter." -ForegroundColor Yellow
npx.cmd eas-cli@latest build --platform android --profile preview

Write-Host ""
Write-Host "Done. Open the 'Install' link above on an Android phone (or scan the QR code)." -ForegroundColor Green
Write-Host "Share the same link with your testers. Each phone may ask to allow installs from the browser: allow it." -ForegroundColor Green
