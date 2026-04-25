#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
STANDALONE_DIR="$PROJECT_ROOT/.next/standalone"
STANDALONE_NEXT_DIR="$STANDALONE_DIR/.next"
STANDALONE_STATIC_DIR="$STANDALONE_NEXT_DIR/static"
SOURCE_STATIC_DIR="$PROJECT_ROOT/.next/static"
SOURCE_PUBLIC_DIR="$PROJECT_ROOT/public"
STANDALONE_PUBLIC_DIR="$STANDALONE_DIR/public"

if [[ ! -f "$STANDALONE_DIR/server.js" ]]; then
  echo "error: standalone server missing at $STANDALONE_DIR/server.js" >&2
  echo "run 'pnpm build' first" >&2
  exit 1
fi

mkdir -p "$STANDALONE_NEXT_DIR"

if [[ -d "$SOURCE_STATIC_DIR" ]]; then
  rm -rf "$STANDALONE_STATIC_DIR"
  cp -R "$SOURCE_STATIC_DIR" "$STANDALONE_STATIC_DIR"
fi

if [[ -d "$SOURCE_PUBLIC_DIR" ]]; then
  rm -rf "$STANDALONE_PUBLIC_DIR"
  cp -R "$SOURCE_PUBLIC_DIR" "$STANDALONE_PUBLIC_DIR"
fi

cd "$STANDALONE_DIR"

# Source .env if it exists (consistent with Docker entrypoint behavior)
# NEXT_PUBLIC_* vars are already baked into the bundle at build time,
# but server-side vars (AUTH_*, OPENCLAW_*, etc.) need this to take effect.
if [[ -f "$PROJECT_ROOT/.env" ]]; then
  set -a
  . "$PROJECT_ROOT/.env"
  set +a
fi

# Source .env.local after .env so local overrides take effect
if [[ -f "$PROJECT_ROOT/.env.local" ]]; then
  set -a
  . "$PROJECT_ROOT/.env.local"
  set +a
fi

# HIVE data dir (overridable). Defaults to project-local .data so the fork
# still works on fresh clones without a HIVE environment.
export MISSION_CONTROL_DATA_DIR="${MISSION_CONTROL_DATA_DIR:-$PROJECT_ROOT/.data}"
mkdir -p "$MISSION_CONTROL_DATA_DIR"

# Next.js standalone server reads HOSTNAME/PORT to decide bind address.
# Default to 127.0.0.1:3000 for HIVE (loopback-only, port 3000 per CLAUDE.md).
export HOSTNAME="${HOSTNAME:-127.0.0.1}"
export PORT="${PORT:-3000}"

SERVER_FILE="$STANDALONE_DIR/server.js"
if [[ ! -f "$SERVER_FILE" ]]; then
  echo "error: standalone server missing at $SERVER_FILE" >&2
  echo "run 'pnpm build' first" >&2
  exit 1
fi

exec node "$SERVER_FILE"
