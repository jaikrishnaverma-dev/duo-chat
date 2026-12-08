#!/usr/bin/env bash
set -euo pipefail

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="${BASE_DIR}/server"
PID_FILE="${SERVER_DIR}/duo.pid"

if curl -fsS --connect-timeout 2 --max-time 4 "http://145.79.25.57:5055/api/health" >/dev/null 2>&1; then
  exit 0
fi

# Stop only Duo's own PID if stale/hung (never touch other subdomains' Node processes)
if [[ -f "${PID_FILE}" ]]; then
  OLD_PID="$(cat "${PID_FILE}" 2>/dev/null || true)"
  if [[ -n "${OLD_PID}" ]] && kill -0 "${OLD_PID}" 2>/dev/null; then
    kill "${OLD_PID}" 2>/dev/null || true
    sleep 1
    kill -9 "${OLD_PID}" 2>/dev/null || true
  fi
  rm -f "${PID_FILE}"
fi

bash "${BASE_DIR}/run.sh"
