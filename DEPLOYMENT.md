# Eventiq — Deployment & Owner Runbook

Production topology:

| Piece | Where | Defined in |
|---|---|---|
| API (`eventiq-api`) | Render Docker web service: nginx + PHP-FPM 8.3 (`backend/Dockerfile`, supervisord, entrypoint `backend/docker-entrypoint.sh`) | `render.yaml` |
| Worker (`eventiq-worker`) | Same Docker image, `queue:work --queue=default,webhooks,compliance` | `render.yaml` |
| Scheduler (`eventiq-scheduler`) | Same Docker image, cron `* * * * *` → `schedule:run` | `render.yaml` |
| Redis (`eventiq-redis`) | Render Key Value, `maxmemoryPolicy: noeviction` (holds the job queue) | `render.yaml` |
| Database | Neon Postgres, single `DB_URL` connection string | Render dashboard (`sync: false`) |
| Frontend SPA | Render static site `eventiq-frontend` **or** Vercel (root dir `frontend`) | `render.yaml` / `frontend/vercel.json` |
| CI/CD | GitHub Actions; deploy job triggers Render deploy hooks | `.github/workflows/ci-cd.yml` |

Key invariants:

- **No `php artisan serve` in production.** The API is nginx + PHP-FPM.
- **`config:cache` runs at container start** (entrypoint), never at image
  build — cached config bakes in env values.
- **Migrations run once**: Render `preDeployCommand` on the API service,
  plus an idempotent entrypoint safety net gated by `RUN_MIGRATIONS=true`
  (API only). Worker/scheduler never migrate.
- **Env parity**: every `sync: false` variable in `render.yaml` must hold
  the *same* value on api, worker and scheduler. A value set on only one
  service is a production bug (worker can't decrypt QR codes, send mail,
  broadcast, …). Render env groups cannot hold `sync: false`, so the list
  is repeated per service in `render.yaml`.
- **Uploads**: container filesystems are ephemeral and not shared between
  services. Production uploads require S3-compatible storage
  (`FILESYSTEM_DISK=s3` + `AWS_*` on all three services). `storage:link`
  alone loses files on redeploy.
- **Node 22 / PHP 8.3 everywhere**: Render static site, CI, Docker MJML
  runtime, Vercel project setting.

---

## 1. One-time migration: PHP runtime → Docker runtime (owner, ordered)

Render service runtime is immutable, so applying the current
`render.yaml` **recreates** `eventiq-api`, `eventiq-worker` and
`eventiq-scheduler` as Docker services. Do these steps in order:

1. **Snapshot the database** in Neon (branch/backup) before anything.
2. **Copy current secrets out of the Render dashboard** (api service →
   Environment): `APP_KEY` and every `sync: false` value listed in
   `render.yaml` (`DB_URL`, `QR_ENCRYPTION_KEY`, Paystack/Flutterwave,
   mail, Firebase, Termii, Pusher, AWS, Sift, …) and the frontend's
   `VITE_*` values. Store them in your
   password manager, not in the repo.
3. **Create deploy hooks**: for each of api/worker/scheduler/frontend,
   Render Dashboard → service → Settings → Deploy Hook → copy URL.
   Add them as GitHub repository secrets (repo → Settings → Secrets and
   variables → Actions → New repository secret):
   `RENDER_DEPLOY_HOOK_API`, `RENDER_DEPLOY_HOOK_WORKER` (required),
   `RENDER_DEPLOY_HOOK_SCHEDULER`, `RENDER_DEPLOY_HOOK_FRONTEND`
   (optional). This must happen before the blueprint is applied, because
   the blueprint turns `autoDeploy` **off** — CI hooks become the only
   deploy trigger.
4. **Commit `.github/workflows/ci-cd.yml` via the GitHub web UI**
   (the Muse GitHub App cannot push workflow files). Confirm the CI run
   on `main` is green, including the new Postgres and Docker jobs and
   both audit gates. If an audit gate is red, fix/upgrade the flagged
   dependency — do not weaken the gate.
5. **Apply the blueprint**: Render Dashboard → Blueprints → eventiq →
   review the diff (expect api/worker/scheduler recreation) → Apply.
   If the old services still hold the names/URL, Render may suffix the
   new ones; if the API URL changes, update `APP_URL` and
   `VITE_API_BASE_URL` in `render.yaml`, the CI variable
   `VITE_API_BASE_URL`, and the payment webhook URLs (step 8).
6. **Restore secrets on the recreated services**: set `APP_KEY` on
   `eventiq-api` to the *copied* value from step 2 (worker/scheduler
   inherit it via `fromService`; a freshly generated key invalidates
   encrypted data and sessions). Re-enter every `sync: false` value with
   the **same value on all three services**.
7. **Verify**: `GET https://<api>/health` returns 200; worker logs show
   `queue:work` processing (send a test ticket email); scheduler logs
   show `schedule:run` every minute; log in on the SPA (CORS/Sanctum);
   run a sandbox checkout end-to-end before live payments.
8. **Re-point webhooks** if the API URL changed: Paystack and
   Flutterwave dashboard webhook URLs → `https://<api>/api/...`
   (exact routes in `backend/routes/api.php`); Flutterwave secret hash
   must equal `FLUTTERWAVE_WEBHOOK_SECRET_HASH`.
9. **Delete leftovers**: old PHP-runtime services if Render kept them,
   and the old Render Postgres `eventiq-db` (migrated to Neon) to stop
   charges — only after step 7 passes.

## 2. Normal deploys (after the one-time migration)

1. Merge/push to `main`.
2. CI runs: backend tests (SQLite), backend migrations + tests
   (Postgres 16), `composer audit`, frontend lint/typecheck/tests/
   `npm audit --audit-level=high`/build, Docker image builds.
3. If all green, the deploy job POSTs the Render deploy hooks. If the
   required hook secrets are missing, the job **fails** and nothing is
   deployed — it never reports a fake deploy.
4. Render builds the Docker image (`composer install --no-dev` inside
   `backend/Dockerfile`), runs `preDeployCommand`
   (`php artisan migrate --force`, API only; requires a paid instance),
   then starts the new container; the entrypoint caches config, runs
   the gated migration safety net, links storage, and starts
   nginx + PHP-FPM on `$PORT`. Health check: `GET /health`.
5. Confirm in Render: api deploy live + `/health` 200, worker and
   scheduler on the new image, no queue backlog growth in Redis.

Rollback: Render Dashboard → service → Deploys → previous deploy →
Rollback, for api and worker together. Migrations are not auto-reversed;
if a migration is the problem, restore the Neon snapshot/branch instead.

## 3. Frontend on Vercel (alternative to Render static)

1. Vercel → Add New Project → import this repo.
2. **Root Directory: `frontend`** (critical — repo root has no SPA).
   Framework preset: Vite. `frontend/vercel.json` already sets
   `installCommand: npm ci`, `buildCommand: npm run build`,
   `outputDirectory: dist`, SPA rewrite, and cache headers.
3. Project Settings → General → Node.js Version: **22.x**.
4. Environment Variables (Production): `VITE_API_BASE_URL` =
   `https://eventiq-qvh2.onrender.com` (API origin; trailing `/api`
   optional) plus every `VITE_*` public key from `frontend/.env.example`
   that production uses (Paystack/Flutterwave public keys, Firebase,
   Turnstile site key, Pusher key/cluster, Mixpanel). Changing any
   `VITE_*` value requires a redeploy — they are baked into the bundle.
5. **Backend CORS**: append the Vercel origin to the API service env in
   `render.yaml` (then redeploy api):
   `CORS_ALLOWED_ORIGINS=...,https://<project>.vercel.app` and
   `SANCTUM_STATEFUL_DOMAINS=...,<project>.vercel.app` (scheme-less).
   Also set `FRONTEND_URL=https://<project>.vercel.app` on api/worker/
   scheduler so password-reset and ticket links point at the live SPA
   (it currently auto-wires from the Render static site).
6. Verify: SPA loads, login works (no CORS/"Network error"), checkout
   sandbox payment completes, ticket email arrives (worker).

If the SPA stays on Render instead, none of step 5 is needed beyond the
origins already in `render.yaml`; custom domains must be added to both
CORS variables the same way.

## 4. Owner checklist (manual steps code cannot do)

- [ ] Neon snapshot before each risky deploy/migration.
- [ ] Deploy-hook secrets set in GitHub (section 1 step 3).
- [ ] Workflow file committed via GitHub UI whenever it changes.
- [ ] Seeders run once against production where required
      (`SystemTemplatesSeeder`, `SettlementPolicySeeder`,
      `AdminSettingsSeeder`): `php artisan db:seed --class=<Name> --force`
      via Render Shell on the API service.
- [ ] At least two admins / two superadmins exist (maker-checker
      destructive actions deadlock with one), and the bootstrapped
      superadmin is verified.
- [ ] Live admin settings reviewed (maintenance mode, commission, fraud
      thresholds, notification switches; email master switch off also
      blocks password reset).
- [ ] Per-organizer payout baseline confirmed before first live
      settlement.
- [ ] Paystack/Flutterwave sandbox smoke test before live charges;
      webhook URLs + Flutterwave secret hash match production env.
- [ ] `FILESYSTEM_DISK=s3` + `AWS_*` set identically on all three
      services (or accept ephemeral uploads — not recommended).
- [ ] Redis memory monitored; upgrade from free plan before the queue
      fills (`noeviction` means writes fail loudly when full).
- [ ] Do **not** rotate `APP_KEY` around a deploy.

## 5. Local Docker check

```bash
docker build -f backend/Dockerfile -t eventiq-api backend/   # Render context
docker build -f Dockerfile -t eventiq-api-root .             # repo-root context
docker run --rm -p 8080:8080 -e PORT=8080 \
  -e APP_KEY=base64:<32-byte-base64> -e APP_URL=http://localhost:8080 \
  -e DB_CONNECTION=pgsql -e DB_URL=<neon-or-local-pg-url> \
  -e CACHE_STORE=array -e QUEUE_CONNECTION=sync \
  eventiq-api
curl -i http://localhost:8080/health
```

Worker/scheduler locally: append the command, e.g.
`docker run ... eventiq-api php artisan queue:work --queue=default,webhooks,compliance`.

## 6. Auth model — custom sessions, not Sanctum PATs

Sanctum is installed (stateful domains + CSRF cookie, `api` guard), but
**login does not issue a Sanctum personal access token**. It issues a
custom 64-char token, SHA-256-hashed in the `sessions` table (5-session
cap; 7-day absolute / 30-min idle by default, 30-day / 7-day idle with
remember-me). The `bearer` middleware (`BearerTokenAuth`) accepts a
Sanctum session/PAT **or** the custom token, cross-checks the bearer
against the Sanctum-resolved user, and enforces idle/absolute expiry,
password-change invalidation, and suspended / `must_change_password`
gates. Sanctum PATs exist only via CLI admin creation.

Frontend: the shared axios instance (`frontend/src/lib/api.ts`) injects
`Authorization: Bearer …` from token storage (remember-me →
`localStorage`, otherwise `sessionStorage` — documented XSS tradeoff)
plus `X-Device-Token`. **All authenticated calls must go through that
instance**; raw `fetch()` sends cookies only and 401s against
bearer-only endpoints in production.
