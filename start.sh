#!/bin/bash
set -e
cd "$(dirname "$0")"

NODE_BIN="${NODE_BIN:-/usr/bin/node}"
NPM_BIN="${NPM_BIN:-/usr/bin/npm}"

if [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node)"
fi
if [ ! -x "$NPM_BIN" ]; then
  NPM_BIN="$(command -v npm)"
fi

echo "Using Node: $("$NODE_BIN" -v)"

if ! "$NODE_BIN" -e "require('better-sqlite3')" 2>/dev/null; then
  echo "Rebuild better-sqlite3 untuk Node $("$NODE_BIN" -v)..."
  rm -rf node_modules/better-sqlite3/build
  PATH="$(dirname "$NODE_BIN"):/usr/bin:/bin" "$NPM_BIN" rebuild better-sqlite3 --build-from-source
  "$NODE_BIN" -e "require('better-sqlite3')"
  echo "better-sqlite3 OK"
fi

exec "$NODE_BIN" app.js
