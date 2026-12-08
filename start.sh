#!/usr/bin/env bash
set -euo pipefail

# Duo all-in-one startup script (MySQL/MariaDB + Backend API/Socket.io + Frontend Vite)
# Usage:
#   ./start.sh         # Start in development mode (API on :3001 + Vite on :5173)
#   ./start.sh --prod  # Build and start production server on :3001

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${ROOT_DIR}"

MODE="dev"
if [[ "${1:-}" == "--prod" ]]; then
  MODE="prod"
fi

# 1. Load environment variables
if [[ ! -f "${ROOT_DIR}/.env" ]]; then
  echo "[start] .env not found, creating one from .env.example..."
  cp "${ROOT_DIR}/.env.example" "${ROOT_DIR}/.env"
fi

set -a
# shellcheck disable=SC1091
source "${ROOT_DIR}/.env"
set +a

DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-3306}"
DB_USER="${DB_USER:-root}"
DB_PASSWORD="${DB_PASSWORD:-}"
DB_NAME="${DB_NAME:-duo}"

MYSQL_BIN=""
if command -v mysql >/dev/null 2>&1; then
  MYSQL_BIN="$(command -v mysql)"
elif [[ -x "/Applications/XAMPP/xamppfiles/bin/mysql" ]]; then
  MYSQL_BIN="/Applications/XAMPP/xamppfiles/bin/mysql"
fi

MYSQL_ADMIN_BIN=""
if command -v mysqladmin >/dev/null 2>&1; then
  MYSQL_ADMIN_BIN="$(command -v mysqladmin)"
elif [[ -x "/Applications/XAMPP/xamppfiles/bin/mysqladmin" ]]; then
  MYSQL_ADMIN_BIN="/Applications/XAMPP/xamppfiles/bin/mysqladmin"
fi

STARTED_LOCAL_MYSQL=0
LOCAL_MYSQL_PID=""

cleanup() {
  if [[ "${STARTED_LOCAL_MYSQL}" -eq 1 && -n "${LOCAL_MYSQL_PID}" ]]; then
    echo ""
    echo "[start] Stopping local MySQL (PID ${LOCAL_MYSQL_PID})..."
    kill "${LOCAL_MYSQL_PID}" 2>/dev/null || true
    wait "${LOCAL_MYSQL_PID}" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

mysql_is_up() {
  if [[ -n "${MYSQL_ADMIN_BIN}" ]]; then
    MYSQL_PWD="${DB_PASSWORD}" "${MYSQL_ADMIN_BIN}" -h "${DB_HOST}" -P "${DB_PORT}" -u "${DB_USER}" ping --silent >/dev/null 2>&1
    return $?
  fi
  (echo >/dev/tcp/"${DB_HOST}"/"${DB_PORT}") >/dev/null 2>&1
}

# 2. Ensure MySQL is running
if mysql_is_up; then
  echo "[start] MySQL is already running on ${DB_HOST}:${DB_PORT}."
else
  echo "[start] MySQL not detected on ${DB_HOST}:${DB_PORT}; starting local instance..."

  if [[ -x "/Applications/XAMPP/xamppfiles/sbin/mysqld" ]]; then
    LOCAL_DATA="${ROOT_DIR}/.local-mysql/data"
    LOCAL_PID="${ROOT_DIR}/.local-mysql/mysql.pid"
    LOCAL_SOCK="/tmp/duo_local_mysql.sock"
    mkdir -p "${LOCAL_DATA}"

    if [[ ! -d "${LOCAL_DATA}/mysql" ]]; then
      echo "[start] Initializing local MariaDB data directory..."
      /Applications/XAMPP/xamppfiles/bin/mysql_install_db \
        --no-defaults \
        --user="$(whoami)" \
        --basedir=/Applications/XAMPP/xamppfiles \
        --datadir="${LOCAL_DATA}" \
        --auth-root-authentication-method=normal >/dev/null
    fi

    /Applications/XAMPP/xamppfiles/sbin/mysqld \
      --no-defaults \
      --datadir="${LOCAL_DATA}" \
      --socket="${LOCAL_SOCK}" \
      --pid-file="${LOCAL_PID}" \
      --port="${DB_PORT}" \
      --bind-address="${DB_HOST}" \
      --character-set-server=utf8mb4 \
      --collation-server=utf8mb4_unicode_ci >/dev/null 2>&1 &

    LOCAL_MYSQL_PID=$!
    STARTED_LOCAL_MYSQL=1

    for _ in $(seq 1 30); do
      if mysql_is_up; then
        break
      fi
      sleep 0.5
    done
  elif command -v brew >/dev/null 2>&1; then
    brew services start mysql >/dev/null 2>&1 || brew services start mariadb >/dev/null 2>&1 || true
    sleep 2
  fi

  if ! mysql_is_up; then
    echo "[start] ERROR: Could not start or connect to MySQL at ${DB_HOST}:${DB_PORT}." >&2
    exit 1
  fi
  echo "[start] MySQL is ready."
fi

# 3. Ensure database exists and run migrations
if [[ -n "${MYSQL_BIN}" ]]; then
  MYSQL_PWD="${DB_PASSWORD}" "${MYSQL_BIN}" -h "${DB_HOST}" -P "${DB_PORT}" -u "${DB_USER}" \
    -e "CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
fi

echo "[start] Running database migrations..."
npm run migrate

# 4. Install dependencies if node_modules is missing
if [[ ! -d "${ROOT_DIR}/node_modules" ]]; then
  echo "[start] Installing npm dependencies..."
  npm install
fi

# 5. Start backend + frontend servers
if [[ "${MODE}" == "prod" ]]; then
  echo "[start] Building production bundle..."
  npm run build
  echo "[start] Starting Duo production server on http://localhost:${PORT:-3001}"
  npm start
else
  echo "[start] Starting Duo backend (:${PORT:-3001}) and Vite frontend (:5173)..."
  npm run dev
fi
