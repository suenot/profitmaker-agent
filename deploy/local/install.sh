#!/bin/bash
# Installs or updates the agent host of the local Profitmaker terminal on this
# Mac: 127.0.0.1 only, next to the terminal in PROFITMAKER_HOME (default
# ~/.profitmaker). Safe to run again after a release. No sudo.
#
#   bash deploy/local/install.sh [--dry-run] [--no-launchd] [--port N]
#   PROFITMAKER_HOME=/path bash deploy/local/install.sh
set -euo pipefail

usage() {
  sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'
}

DRY=0
LAUNCHD=1
PORT="${PROFITMAKER_AGENT_PORT:-8772}"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --no-launchd) LAUNCHD=0 ;;
    --port) PORT="${2:-}"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done
case "$PORT" in
  ''|*[!0-9]*) echo "--port needs a number" >&2; exit 2 ;;
esac

LABEL=com.suenot.profitmaker-agent
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
H="${PROFITMAKER_HOME:-$HOME/.profitmaker}"
APP="$H/agent/app"
run() {
  if [ "$DRY" = 1 ]; then echo "would run: $*"; else "$@"; fi
}

# 1. Bun and the terminal itself.
command -v bun >/dev/null 2>&1 || { echo "Bun is required: https://bun.sh" >&2; exit 1; }
if [ ! -f "$H/config/config.json" ]; then
  echo "No Profitmaker terminal in $H. Install it first: https://github.com/suenot/profitmaker/blob/master/deploy/local/README.md" >&2
  [ "$DRY" = 1 ] || exit 1
fi
echo "Bun $(bun --version), repo $REPO, home $H, port $PORT"

# 2. A pinned copy of the committed checkout (git archive HEAD): editing the repo never changes
# the running host, and untracked local files never go into it.
[ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] || echo "note: uncommitted changes are not installed; the copy is HEAD $(git -C "$REPO" rev-parse --short HEAD)"
run rm -rf "$APP.new"
run mkdir -p "$APP.new" "$H/logs"
run bash -c 'set -o pipefail; git -C "$1" archive --format=tar HEAD | tar -x -C "$2"' _ "$REPO" "$APP.new"
run bash -c 'cd "$1" && bun install --frozen-lockfile --production' _ "$APP.new"
run rm -rf "$APP"
run mv "$APP.new" "$APP"

# 3. The launchd agent (macOS); elsewhere run deploy/local/run-agent.sh yourself.
if [ "$LAUNCHD" = 0 ] || [ "$(uname)" != Darwin ]; then
  echo "launchd skipped: start it with PROFITMAKER_HOME=$H PROFITMAKER_AGENT_PORT=$PORT bash $APP/deploy/local/run-agent.sh"
  exit 0
fi
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
if [ "$DRY" = 1 ]; then
  echo "would write: $PLIST"
  echo "would run: launchctl bootstrap $DOMAIN $PLIST"
  exit 0
fi
mkdir -p "$(dirname "$PLIST")"
sed -e "s|__PMHOME__|$H|g" -e "s|__HOME__|$HOME|g" -e "s|__PORT__|$PORT|g" "$APP/deploy/local/$LABEL.plist" > "$PLIST"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
# bootout is asynchronous: bootstrap again until the old instance is gone.
LOADED=0
for _ in 1 2 3 4 5 6; do
  sleep 1.5
  if launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null; then LOADED=1; break; fi
done
[ "$LOADED" = 1 ] || { echo "launchctl bootstrap failed for $LABEL" >&2; exit 1; }

# 4. It answers.
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:$PORT/healthz" 2>/dev/null; then echo; echo "Agent host: http://127.0.0.1:$PORT"; exit 0; fi
  sleep 1
done
echo "The agent host does not answer on port $PORT; see $H/logs/agent.log" >&2
exit 1
