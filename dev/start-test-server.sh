#!/bin/sh
# Runs a throwaway Quire server for trying the plugin, on port 8297 so it
# doesn't clash with a Quire you already run on 8196. Its pages and account
# live in dev/server/; delete that folder to start over. Choose its password
# yourself: QUIRE_DEV_PASSWORD=something ./dev/start-test-server.sh
set -e
cd "$(dirname "$0")"
mkdir -p server/notes server/data
QUIRE_NOTES_DIR="$PWD/server/notes" \
QUIRE_DATA_DIR="$PWD/server/data" \
QUIRE_LISTEN="127.0.0.1:8297" \
QUIRE_PASSWORD="${QUIRE_DEV_PASSWORD:?Set QUIRE_DEV_PASSWORD to the password you want for the test server}" \
QUIRE_NAME="Plugin tester" \
QUIRE_SCAN_INTERVAL="2s" \
exec ./bin/quire
