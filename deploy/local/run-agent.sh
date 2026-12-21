#!/bin/bash
# Runs the agent host of the local Profitmaker terminal, on 127.0.0.1 only.
# launchd starts it (com.suenot.profitmaker-agent); it also runs by hand on Linux.
set -euo pipefail
export PROFITMAKER_HOME="${PROFITMAKER_HOME:-$HOME/.profitmaker}"
BUN="${BUN:-$(command -v bun || echo "$HOME/.bun/bin/bun")}"
cd "$PROFITMAKER_HOME/agent/app"
exec "$BUN" src/main.ts
