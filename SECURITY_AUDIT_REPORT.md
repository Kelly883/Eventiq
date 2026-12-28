# Eventiq Production Security Audit — 2026-12-28 (phases 0–15, local only)

Base: live `a582deca` + publish-fix3 tree, isolated copy `~/workspace/Eventiq-security-audit`. No push/deploy/prod changes. 383 routes inventoried.

## Verdict
**HOLD for owner approval to push.** High findings fixed locally with regression tests; several owner-decision items remain (below). Do not claim production-ready until CI green on the pushed head + live checks.

## Fixed locally
| Sev | Finding | Fix |
|---|---|---|
| High | Organizer could un-flag/un-cancel own event via PATCH status | Transition guard: flagged/cancelled/archived admin-only |
| High | QR SVGs on public disk at predictable path | No public-disk write; render on demand owner-auth. **Owner: purge existing `qrcodes/*` + consider nonce rotation** |
| High | Flutterwave refund webhook double-count (comment `<ref> <reason>` vs exact match) | Parse first token |
| High | Refund webhook dedupe race / overwrite | existing `processed_webhook_events` unique triple + insertOrIgnore inside tx |
| High | Refund job swallowed ticket-void failure, marked completed | Rethrow; never complete with valid ticket |
| High | Payout reconcile treated any error as not-found → double payout risk | Fail closed unless definitive not-found |
| Med | API keys survived suspension/deletion | Middleware checks owner active; profile delete revokes keys/webhooks + clears `role_id` |
| Med | Admin bootstrap fail-open without setup token | Fail closed in production |
| Med | SPA no security headers; prod CORS localhost | render.yaml headers (CSP Report-Only first), localhost removed |
| Med | Webhook SSRF any port | 443 only (80/443 http-local) |
| Med | Gateway response bodies logged (PII) | Log status only |
| Med | Avatar original bytes EXIF/GPS, no pixel cap | GD re-encode 400px, 16MP cap |
| Med | Check-in: cancelled/flagged, revoked QR, future scan | Central gates in CheckInService |
| Low | `seed_payouts.php` prod-runnable; dockerignore gaps | Prod guard + dockerignore |
| Low | API-key rotate resurrects revoked; password max:72 gaps; payout-method ownership; offline payload/entity mismatch | All fixed |

## Owner decisions / not fixed
- Guest refund email-as-credential → signed expiring guest token (contract change).
- Offline bundle raw QR payloads to door devices → verifier/asymmetric design; fraud-held offline QR.
- SMS pumping per-target caps; venue-staff enumeration invite flow.
- Admin 2FA enforcement; token-in-web-storage tradeoff; CSP Report-Only → enforce after violation check.
- `TRUSTED_PROXIES="*"` verify Render XFF behaviour in staging before narrowing.
- Tracked test APP_KEYs — verify never used outside tests, rotate if so.
- Settlement carry race, manual settlement currency/caps, refund creation locking (money-path hardening, maker-checker mitigates).
- Dependency audits: composer audit CI-gated (commonmark fixed a582deca); npm audit registry 403 here — CI gates frontend; mjml/root not CI-covered, add.
- Turnstile disabled in render.yaml — enable or accept.

## Evidence
- New `SecurityAudit20261228Test`: 4/4 (webhook port, Flutterwave ref parse, QR not public, bootstrap fail-closed).
- Targeted: AdminSetup+ApiKey 45/45, CheckIn+OrganizerEvent 199/199, refund webhook regressions 45/45 after dedupe-schema fix (initial 470-test run: 1 error+5 failures, all that schema mismatch).
- Verified sound: server-priced checkout, exact gateway verification, webhook signatures fail-closed, SSRF IP pinning, IDOR owner-scoping, session/token lifecycle, audit redaction, XSS sanitizers.

## Remaining items implemented locally 2026-12-28 (security-remaining tree)
- QR: `php artisan qr:purge-public-images` dry-run default; `--force` deletes `qrcodes/*` (disk public|s3); `--rotate-nonces --force` rotates qr_nonce+payload for valid future tickets (leaked payloads stop verifying, owners re-fetch).
- Guest refund: signed expiring ticket-scoped token emailed via POST /api/refunds/guest-token (generic 202); email alone rejected (REFUND_ALLOW_GUEST_EMAIL_CREDENTIAL=false default rollback switch); token single-use for request creation.
- Admin 2FA TOTP: setup/confirm/disable/status, encrypted secret, hashed one-time recovery codes, login 428 gate; REQUIRE_ADMIN_2FA flags unenrolled admins.
- CSP: POST /api/csp-report aggregates sanitized violations; GET /api/admin/csp-reports enforce_ready when empty; render.yaml Report-Only + report-uri. Enforce only after zero violations in prod.
