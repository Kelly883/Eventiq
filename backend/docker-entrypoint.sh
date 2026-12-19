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
    php artisan migrate --force --no-interaction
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
# Regex (not literal 8080) so a restart with a different PORT still works.

echo "==> Configuring nginx for port ${NGINX_PORT}..."
sed -i -E "s/listen [0-9]+;/listen ${NGINX_PORT};/" /etc/nginx/conf.d/default.conf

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

echo "==> Starting services on port ${NGINX_PORT}..."
exec /usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf
