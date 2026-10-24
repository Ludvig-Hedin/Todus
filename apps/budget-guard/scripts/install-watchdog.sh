#!/bin/zsh
# Installs the budget watchdog as a launchd agent on this Mac (every 15 minutes).
# Uninstall: launchctl bootout gui/$(id -u)/com.ludvighedin.cf-budget-watchdog && rm ~/Library/LaunchAgents/com.ludvighedin.cf-budget-watchdog.plist
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
BUN="$(command -v bun)"
PLIST="$HOME/Library/LaunchAgents/com.ludvighedin.cf-budget-watchdog.plist"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.ludvighedin.cf-budget-watchdog</string>
  <key>ProgramArguments</key><array><string>$BUN</string><string>$REPO/apps/budget-guard/scripts/watchdog.ts</string></array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$(dirname "$BUN"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/cf-budget-watchdog.out</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/cf-budget-watchdog.out</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/com.ludvighedin.cf-budget-watchdog" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Installed. Log: ~/Library/Logs/cf-budget-watchdog.log"
