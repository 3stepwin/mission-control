#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

cd "$PROJECT_ROOT"

LAUNCH_PORT="${PORT:-}"
LAUNCH_HOSTNAME="${HOSTNAME:-}"

set -a
source .env
[[ -f .env.local ]] && source .env.local
set +a

if [[ -n "$LAUNCH_PORT" ]]; then
  export PORT="$LAUNCH_PORT"
fi

if [[ -n "$LAUNCH_HOSTNAME" ]]; then
  export HOSTNAME="$LAUNCH_HOSTNAME"
fi

mkdir -p .data
exec pnpm start:standalone
