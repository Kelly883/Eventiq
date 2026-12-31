#!/bin/bash
set -euo pipefail

# ─── Eventiq Laravel Backend — Docker Entrypoint ─────────────────────────────
#
# One image, three roles (see render.yaml):
#   web       no arguments        -> supervisord (nginx + PHP-FPM) on $PORT
#   worker    dockerCommand args  -> exec php artisan queue:work ...
#   scheduler dockerCommand args  -> exec php artisan schedule:run
# Render's preDeployCommand also arrives as arguments
# (php artisan migrate --force) and is exec'd the same way.
#
# Runtime setup (all roles): validate APP_KEY, writable dirs,
# config:cache + view:cache. Config is cached HERE, at container start,
# never at image build: cached config bakes in env values and build-time
# env is not runtime env.
#
# Migrations run ONLY in web role and ONLY when RUN_MIGRATIONS=true
# (render.yaml sets it true on eventiq-api, false on worker/scheduler;
# preDeployCommand migrates before traffic shifts, this is the
# idempotent safety net). Worker/scheduler must never migrate.
#
# It does NOT generate APP_KEY, expose secrets, or run destructive
# database commands.
# ─────────────────────────────────────────────────────────────────────────────

cd /var/www/html

echo "==> Eventiq backend starting (role: ${1:-web})..."

export NGINX_PORT="${PORT:-8080}"

# ─── 1. Validate critical config ─────────────────────────────────────────────

if [ -z "${APP_KEY:-}" ]; then
    echo "FATAL: APP_KEY is not set. Set the existing production APP_KEY in Render (do not generate a new one for an existing database)."
    exit 1
fi

if [ -z "${APP_URL:-}" ]; then
    echo "WARNING: APP_URL is not set. Some features may not work correctly."
fi

# ─── 2. Prepare writable directories ─────────────────────────────────────────

mkdir -p storage/logs storage/framework/cache/data storage/framework/sessions \
    storage/framework/views storage/app/public storage/app/private bootstrap/cache

chown -R www-data:www-data storage bootstrap/cache 2>/dev/null || true
chmod -R 775 storage bootstrap/cache 2>/dev/null || true

# ─── 3. Cache config/views at runtime (env-dependent) ────────────────────────

echo "==> Caching Laravel configuration (runtime env)..."
php artisan config:cache --no-interaction

# Route cache intentionally skipped: closure routes are incompatible with
# php artisan route:cache, and a stale route cache has masked new routes.
php artisan view:cache --no-interaction 2>/dev/null || {
    echo "WARNING: view:cache failed (non-fatal)"
}

chown -R www-data:www-data storage bootstrap/cache 2>/dev/null || true
chmod -R 775 storage bootstrap/cache 2>/dev/null || true

# ─── 4. Worker / scheduler / pre-deploy: exec the given command ──────────────

if [ "$#" -gt 0 ]; then
    echo "==> Exec: $*"
    exec "$@"
fi

# ─── 5. Web role: migrations (gated) ─────────────────────────────────────────

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
    echo "==> Running database migrations..."
    # Errors are NOT suppressed: serving on an incomplete schema is worse
    # than failing the deploy (Render keeps the previous instance live).
    # Lock waits are bounded (PGOPTIONS): a migration queued behind a
    # lock held by the still-live previous instance must fail fast and
    # visibly, never hang until Render's port-scan timeout kills the
    # deploy with no diagnosis (2026-12-31, migration 000106). One
    # retry after a pause covers transient contention.
    if ! PGOPTIONS="-c lock_timeout=15000 -c statement_timeout=300000" \
        php artisan migrate --force --no-interaction; then
        echo "WARNING: migrations failed; retrying once in 15s..."
        sleep 15
        PGOPTIONS="-c lock_timeout=15000 -c statement_timeout=300000" \
            php artisan migrate --force --no-interaction
    fi
    echo "==> Database migrations completed."
else
    echo "==> RUN_MIGRATIONS=false — skipping migrations."
fi

# ─── 6. Storage symlink ──────────────────────────────────────────────────────
# Exposes storage/app/public at /storage. NOTE: container filesystem is
# ephemeral and not shared with the worker — production uploads belong on
# S3 (FILESYSTEM_DISK=s3 + AWS_*), see render.yaml / DEPLOYMENT.md.

php artisan storage:link --force --no-interaction 2>/dev/null || {
    echo "WARNING: storage:link failed (non-fatal, may already exist)"
}
chown -R www-data:www-data storage bootstrap/cache 2>/dev/null || true

# ─── 7. Configure nginx for Render PORT ──────────────────────────────────────
# Rewrite the whole listen directive (not just the number) so the bind
# is always explicit IPv4 0.0.0.0:$PORT — Render's port scan probes
# IPv4, and a bare/IPv6-only listen leaves the deploy to die with
# "Port scan timeout reached, no open ports detected" while
# supervisord reports nginx RUNNING. Also drop Debian's default site
# (listen 80 default_server): it is not our app and only confuses
# port detection and request routing.

case "${NGINX_PORT}" in
    ''|*[!0-9]*)
        echo "FATAL: PORT '${NGINX_PORT}' is not a number."
        exit 1
        ;;
esac

echo "==> Configuring nginx for port ${NGINX_PORT}..."
rm -f /etc/nginx/sites-enabled/default
sed -i -E "s|^[[:space:]]*listen [^;]+;|    listen 0.0.0.0:${NGINX_PORT};|" \
    /etc/nginx/conf.d/default.conf
grep -E '^[[:space:]]*listen ' /etc/nginx/conf.d/default.conf || {
    echo "FATAL: no listen directive in /etc/nginx/conf.d/default.conf"
    exit 1
}
nginx -t

# ─── 8. ClamAV (optional, web role only) ─────────────────────────────────────

if [ "${CLAMAV_ENABLED:-false}" = "true" ]; then
    echo "==> ClamAV enabled — updating signatures..."
    mkdir -p /var/run/clamav /var/log/clamav
    chown -R www-data:www-data /var/run/clamav /var/log/clamav 2>/dev/null || true
    freshclam --stdout 2>&1 | head -20 || {
        echo "WARNING: freshclam failed (non-fatal)"
    }
    # Enable clamd only (scoped to its supervisord section).
    sed -i '/^\[program:clamd\]/,/^\[/ s/^autostart=false/autostart=true/' \
        /etc/supervisor/conf.d/supervisord.conf || true
else
    echo "==> ClamAV disabled (set CLAMAV_ENABLED=true to enable)"
fi

# ─── 9. Start nginx + PHP-FPM ────────────────────────────────────────────────
# Start supervisord in the background first and prove the port is
# actually accepting TCP connections before declaring startup done.
# Previously this exec'd supervisord blind: nginx could report
# RUNNING without a reachable IPv4 listener and Render burned its
# whole ~14-minute port-scan timeout before killing the deploy,
# with nothing in the logs saying why. Now a bind failure fails
# fast (previous instance stays live) with diagnostics attached.

echo "==> Starting services on port ${NGINX_PORT}..."
/usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf &
SUPERVISORD_PID=$!

# Forward platform stop signals to supervisord.
trap 'kill -TERM "${SUPERVISORD_PID}" 2>/dev/null || true' TERM INT QUIT

port_open=""
for _ in $(seq 1 60); do
    if (exec 3<>"/dev/tcp/127.0.0.1/${NGINX_PORT}") 2>/dev/null; then
        exec 3>&- 3<&- || true
        port_open="yes"
        break
    fi
    if ! kill -0 "${SUPERVISORD_PID}" 2>/dev/null; then
        break
    fi
    sleep 1
done

if [ -z "${port_open}" ]; then
    echo "FATAL: nothing listening on 127.0.0.1:${NGINX_PORT} after 60s."
    echo "--- listening sockets ---"
    ss -tlnp 2>/dev/null || cat /proc/net/tcp /proc/net/tcp6 2>/dev/null || true
    echo "--- nginx config test ---"
    nginx -t 2>&1 || true
    echo "--- nginx error log ---"
    tail -n 50 /var/log/nginx/error.log 2>/dev/null || true
    kill -TERM "${SUPERVISORD_PID}" 2>/dev/null || true
    wait "${SUPERVISORD_PID}" 2>/dev/null || true
    exit 1
fi

echo "==> Listening on 0.0.0.0:${NGINX_PORT} (TCP connect OK)."
# Non-fatal HTTP sanity log: status only, never fails startup —
# /health also checks the DB, which may lag a cold Neon wake-up.
health_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
    "http://127.0.0.1:${NGINX_PORT}/health" 2>/dev/null || echo "unreachable")"
echo "==> Local /health HTTP status: ${health_code}"

wait "${SUPERVISORD_PID}"
