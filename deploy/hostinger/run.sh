#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/alt/alt-nodejs20/root/usr/bin:$PATH"

BASE_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_DIR="${BASE_DIR}/server"
PID_FILE="${SERVER_DIR}/duo.pid"
LOG_FILE="${SERVER_DIR}/server.log"

cd "${SERVER_DIR}"

if [[ -f "${SERVER_DIR}/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${SERVER_DIR}/.env"
  set +a
fi

export NODE_ENV="${NODE_ENV:-production}"
export PORT="${PORT:-5055}"

# Avoid starting a duplicate process if already alive
if [[ -f "${PID_FILE}" ]]; then
  OLD_PID="$(cat "${PID_FILE}" 2>/dev/null || true)"
  if [[ -n "${OLD_PID}" ]] && kill -0 "${OLD_PID}" 2>/dev/null; then
    exit 0
  fi
fi

# Rotate log if > 5MB
if [[ -f "${LOG_FILE}" ]] && [[ "$(wc -c < "${LOG_FILE}" 2>/dev/null || echo 0)" -gt 5242880 ]]; then
  tail -n 2000 "${LOG_FILE}" > "${LOG_FILE}.tmp" && mv "${LOG_FILE}.tmp" "${LOG_FILE}"
fi

NODE_BIN="/opt/alt/alt-nodejs20/root/usr/bin/node"
if [[ ! -x "${NODE_BIN}" ]]; then
  NODE_BIN="$(command -v node)"
fi

nohup "${NODE_BIN}" --max-old-space-size=384 "${SERVER_DIR}/dist/index.js" >> "${LOG_FILE}" 2>&1 < /dev/null &
echo $! > "${PID_FILE}"
