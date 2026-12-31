<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Support\Facades\Broadcast;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\ServiceProvider;
use App\Features\Pricing\Models\PricingWindow;
use App\Features\Pricing\Observers\PricingWindowObserver;
use App\Models\Event;
use App\Models\Organizer;
use App\Features\Checkout\Models\Ticket;
use App\Observers\EventObserver;
use App\Observers\TicketObserver;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        //
    }

    public function boot(): void
    {
        // Audit #74/#75: explicit prod env must not re-open the
        // log-mailer/debug-log defaults (see ProductionConfigGuard).
        \App\Support\ProductionConfigGuard::enforce();

        // Broadcast channel authorization under the same bearer-token auth
        // as the rest of the API (default web-session auth would reject the
        // SPA's token). Frontend Echo posts to /api/broadcasting/auth.
        Broadcast::routes(['prefix' => 'api', 'middleware' => ['bearer']]);
        require base_path('routes/channels.php');

        // notifications.email_enabled master switch: cancels every
        // outgoing mail (queued mailables included — the event
        // fires in the worker at send time) while disabled.
        \Illuminate\Support\Facades\Event::listen(
            \Illuminate\Mail\Events\MessageSending::class,
            function () {
                return \App\Features\admin\Support\PlatformSettings::emailEnabled()
                    ? null
                    : false;
            }
        );

        RateLimiter::for('api', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });

        // Checkout order/payment creation: 20/min per user. Each call
        // reserves inventory and hits the gateway; 60/min generic is
        // more headroom than a buyer needs and invites card-testing.
        // Canonical offline ticket sync: 60/min per user+device. Pages
        // are 200 tickets, so 60 pages/min covers a 12k-ticket first
        // sync while stopping authenticated full-dump hammering. The
        // device token is hashed into the key (never stored raw).
        RateLimiter::for('offline-sync', function ($request) {
            $device = $request->header('X-Device-Token');
            $key = ($request->user()?->id ?: $request->ip())
                .':'.($device ? hash('sha256', strtolower($device)) : 'no-device');
            return Limit::perMinute(60)->by($key);
        });

        // PRD step 148: 10/min per user (reserves inventory + gateway).
        // PRD 285: payment-intent creation 5/min per user.
        RateLimiter::for('checkout-create', function ($request) {
            return Limit::perMinute(5)->by($request->user()?->id ?: $request->ip());
        });
        // PRD 285: cart verify 30/min, order read 60/min.
        RateLimiter::for('cart-verify', function ($request) {
            return Limit::perMinute(30)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('order-show', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });

        // PRD step 148: fraud checks + admin fraud reads 20/min per user.
        RateLimiter::for('fraud-check', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('fraud-admin', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        // PRD 275: fraud review decisions 10/min per admin (stricter
        // than the 20/min fraud reads; stacked on fraud-admin).
        RateLimiter::for('fraud-review', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });

        // Payout-method / saved payment-method writes (bank-account
        // verification lookups, tokenisation): 10/min per user.
        RateLimiter::for('payment-method-write', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });

        // Payout account-name auto-resolve (form lookup): holder-name
        // probing bounds (audit 2026-12-30 #10/#11) — per user, per
        // IP (fresh accounts do not reset the budget) and per target
        // account number across all callers.
        RateLimiter::for('payout-account-resolve', function ($request) {
            $limits = [
                Limit::perMinute(5)->by('user:' . ($request->user()?->id ?: $request->ip())),
                Limit::perMinute(20)->by('ip:' . $request->ip()),
            ];
            $account = (string) $request->input('account_number', '');
            if (preg_match('/^\d{10}$/', $account)) {
                $limits[] = Limit::perMinute(5)->by('acct:' . hash('sha256', $account));
            }

            return $limits;
        });

        // PRD 297: payment-method reads 30/min, set-default 20/min,
        // organizer connect/settings 5/min (all per user).
        RateLimiter::for('payment-method-read', fn($req) => Limit::perMinute(30)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('payment-method-set-default', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('organizer-payment-settings', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));

        // Organizer onboarding/verification (per user): become 5/min,
        // status reads 30/min, phone OTP request+confirm 5/min each
        // (plus the 60s resend cooldown + 5-attempt cap in the OTP
        // store), bank name-match 5/min (gateway resolve is billable
        // and account-number probing must stay slow).
        RateLimiter::for('organizer-become', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('organizer-verification-read', fn($req) => Limit::perMinute(30)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('organizer-verification-otp', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('organizer-verification-kyc', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('organizer-verification-bank', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));

        // PRD 293 (batch F re-measure): the console bucket is now
        // method-aware. Writes hit the checklist 5/min via
        // admin-write below. Reads: dashboard fan-out is 3 parallel
        // GETs (metrics+alerts+activity) polled every 60s = 3/min
        // steady state, but the bucket is shared across every console
        // read (users/events/payments/settings/approvals lists +
        // search/filter/pagination refetches), so the checklist
        // 20/min shared-read bucket 429s normal navigation between
        // sections while the dashboard tab polls. Closest safe:
        // 60/min reads (ACCEPTED-DEVIATION from 20, with the fan-out
        // numbers above; per-section buckets — dashboard/activity/
        // alerts/delivery/refunds/settlements/compliance — already
        // sit at 20/min or below). Non-GET requests through this
        // group bucket also cap at 5/min so no write path escapes
        // the write limit by missing its admin-write middleware.
        RateLimiter::for('admin', function ($request) {
            $read = $request->isMethod('GET') || $request->isMethod('HEAD');

            // Distinct keys: reads must not consume the write budget.
            return Limit::perMinute($read ? 60 : 5)
                ->by(($request->user()?->id ?: $request->ip()).($read ? ':admin-read' : ':admin-write'));
        });

        // PRD 293: admin-console writes 5/min per admin (checklist
        // value). Bulk actions are single bulk-endpoint calls, and
        // destructive actions additionally sit behind maker-checker
        // approvals, so 5/min does not block legitimate moderation.
        RateLimiter::for('admin-write', function ($request) {
            return Limit::perMinute(5)->by($request->user()?->id ?: $request->ip());
        });

        // Generic auth throttle for register/reset (less strict than login/forgot).
        // Bumped from 5 to 10/min to avoid false 429s during normal user flows
        // (register→login→forgot→reset) on file cache in production.
        RateLimiter::for('auth', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });

        // Admin setup: 5 attempts per hour per IP (one-time bootstrap, abuse prevention)
        RateLimiter::for('admin-setup', function ($request) {
            return Limit::perHour(5)->by($request->ip());
        });

        // Admin setup status check (GET): the register page calls this
        // once per visit; 20/min per IP is ample and stops enumeration
        // polling of whether bootstrap is still open.
        RateLimiter::for('admin-setup-check', function ($request) {
            return Limit::perMinute(20)->by($request->ip());
        });

        // Login limiting lives in AuthController: failure-only
        // (5/email, 20/IP per 15m); throttle middleware would
        // count successes and lock out shared-NAT users.

        // Forgot-password: 3 requests per hour per IP (abuse prevention), plus
        // 5 requests per hour per email to slow distributed attacks that
        // rotate IPs while targeting a single address. Returning an array of
        // Limit objects applies every constraint (all must pass).
        RateLimiter::for('forgot-password', function ($request) {
            $emailInput = $request->input('email', '');
            $email = is_string($emailInput) ? $emailInput : ''; // array input must 422 in validation, not 500 here
            $emailKey = $email !== '' ? 'email_' . sha1(strtolower($email)) : 'email_unknown';

            return [
                Limit::perMinutes(60, 3)->by($request->ip()),
                Limit::perMinutes(60, 5)->by($emailKey),
            ];
        });

        // event-ticketing-prd-export: EventBrowsePage and CategoryBrowsePage
        // both explicitly specify "Rate limit 30/min per IP to prevent
        // scraping" under SECURITY. Always by IP specifically, not
        // $request->user()?->id -- these are genuinely public,
        // unauthenticated endpoints (auth:sanctum isn't applied to them at
        // all), so there's never a user to key on in the first place.
        RateLimiter::for('discovery', function ($request) {
            return Limit::perMinute(30)->by($request->ip());
        });

        // Webhooks: rate limit to prevent flood attacks and gateway verification
        // API exhaustion from spoofed requests. Paystack/Flutterwave send
        // webhooks asynchronously, so 30/min is generous but protects against
        // abuse. Keyed by IP since webcalls come from gateway IPs, not users.
        RateLimiter::for('webhooks', function ($request) {
            return Limit::perMinute(30)->by($request->ip());
        });

        // Saved-method charge action submits (OTP/PIN): 5/min per user.
        // Combined with the per-payment attempt cap in the charge service.
        RateLimiter::for('payment-action', function ($request) {
            return Limit::perMinute(5)->by($request->user()?->id ?: $request->ip());
        });

        // Admin user/role/permission management — 10/min per admin (strict)
        RateLimiter::for('admin-users', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('admin-roles-assign', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('admin-permissions', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('admin-audit-log', function ($request) {
            // PRD 271: 10/min per admin, same as the other three
            // role/permission endpoints.
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });

        // Organizer profile — public 20/min per IP (scraping) but per-user if authed to avoid campus NAT throttling legit users
        RateLimiter::for('organizer-public', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-public-events', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-update', function ($request) {
            return Limit::perMinute(5)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-avatar', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        // Step 192: follow toggles and contact-form mail (anti-spam).
        RateLimiter::for('organizer-follow', function ($request) {
            return Limit::perMinute(30)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-contact', function ($request) {
            return Limit::perHour(5)->by($request->user()?->id ?: $request->ip());
        });

        // Organizer event management — PRD 272: list 30/min, show
        // 60/min, create/update/delete 10/min each, banner 5/min.
        RateLimiter::for('organizer-events', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-events-list', function ($request) {
            return Limit::perMinute(30)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-events-write', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-events-delete', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-events-create', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        // 30/min (was PRD 272's 5/min): bulk catalogue work uploads
        // one banner per event back-to-back, and every failed attempt
        // also counts — at 5/min the 6th event in a batch (events
        // 13-18, 2026-12-28) 429ed with a generic frontend failure.
        // Authenticated owner-only + 5MB/image validation still bound abuse.
        RateLimiter::for('organizer-banner', function ($request) {
            return Limit::perMinute(30)->by($request->user()?->id ?: $request->ip());
        });

        // Ticketing — stricter per-user limit to prevent abuse during bulk tier edits
        RateLimiter::for('organizer-ticketing', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });

        // Pricing (PRD step 141) — per-user: list/show 20/min,
        // create/update/delete/restore 10/min, preview 20/min.
        // Attendee pricing rides 'discovery' (30/min per IP).
        RateLimiter::for('organizer-pricing', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-pricing-write', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('organizer-pricing-preview', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });

        // Ticket inventory — per spec (Step 142): summary 20/min, inventory 20/min, adjust 5/min, export 20/min (PRD 273 GET), audit-log 20/min (all per user)
        RateLimiter::for('inventory-summary', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('inventory-detail', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('inventory-adjust', function ($request) {
            return Limit::perMinute(5)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('inventory-export', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('inventory-audit', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('ticket-tier-update', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });

        // Dashboard — PRD step 144: each GET endpoint 20/min per user
        // in its own bucket, preferences PATCH 10/min per user.
        RateLimiter::for('dashboard-metrics', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-organizer-overview', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-events', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-event-detail', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-preferences', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-preferences-update', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('my-tickets', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-overview', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('ticket-details', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-preferences-write', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('dashboard-activity', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('admin-dashboard', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('admin-activity-feed', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('admin-alerts', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });

        // Analytics — 20/min per user for all analytics endpoints
        RateLimiter::for('analytics-summary', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('event-patch', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('payout-list', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('analytics-sales-velocity', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('analytics-detailed', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        // PRD 282: comparison 10/min per user.
        RateLimiter::for('analytics-comparison', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('analytics-export', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });

        // Delivery endpoints (PRD step 149) — status 20/min, resend
        // 10/min per user.
        RateLimiter::for('delivery-status', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('delivery-resend', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        // PRD 259: delivery contact verification code request/confirm
        // 5/min per user (on top of the 60s resend cooldown, 15-min
        // expiry and 5-attempt cap enforced in the controller).
        RateLimiter::for('delivery-verification', function ($request) {
            return Limit::perMinute(5)->by($request->user()?->id ?: $request->ip());
        });
        // PRD 286: admin delivery list 20/min per admin (not generic admin 120).
        RateLimiter::for('admin-delivery', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('qr-generate', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('qr-verify', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('qr-check-in', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('qr-void', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('qr-sync', function ($request) {
            return Limit::perMinute(30)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('qr-analytics', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });

        // Venue check-in endpoints
        RateLimiter::for('venue-check-in-search', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('venue-check-in-stats', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('venue-check-in-export', function ($request) {
            return Limit::perMinute(5)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('venue-bulk-check-in', function ($request) {
            $eventId = $request->input('event_id', 'default');
            return Limit::perMinute(30)->by(($request->user()?->id ?: $request->ip()) . ':' . $eventId);
        });
        RateLimiter::for('venue-detect-duplicate', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('venue-offline-sync', function ($request) {
            return Limit::perMinute(10)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('venue-manual-check-in', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        // Email template endpoints — tiered rate limits (list 30/min, detail 20/min,
        // write 10/min, send-test 5/min) per admin user.
        RateLimiter::for('email-templates-list', fn($req) => Limit::perMinute(30)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('email-templates-detail', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('email-templates-write', fn($req) => Limit::perMinute(10)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('email-templates-send-test', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));

        // Push notification endpoints — device tokens 10/min (PRD 290), templates 20/min, send-test 5/min per user.
        RateLimiter::for('push-device-token', fn($req) => Limit::perMinute(10)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('push-templates', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('push-templates-send-test', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('push-preferences', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('push-preferences-write', fn($req) => Limit::perMinute(10)->by($req->user()?->id ?: $req->ip()));

        // Refund endpoints — refund request 5/hour per user (reduced from 5/min to prevent abuse).
        RateLimiter::for('refund-request', fn($req) => Limit::perHour(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('refund-status', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        // PRD 291: appeal is a write (own bucket, not the 20/min read
        // bucket); admin refund reads 20/min, writes 5/min, export 5/min.
        RateLimiter::for('refund-appeal', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('admin-refunds-read', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('admin-refunds-write', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('admin-refunds-export', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));

        // Payout list endpoint — 20 requests per minute per organiser (or per IP),
        // returns 429 on the 21st request within the rolling window.
        RateLimiter::for('payouts-list', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        // PRD 292: settlement reads 20/min, writes (approve/reject/
        // process/retry/fail/generate/baseline/policy) 5/min, export 5/min.
        RateLimiter::for('admin-settlements-read', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('admin-settlements-write', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('admin-settlements-export', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));

        RateLimiter::for('compliance-list', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('compliance-export', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('compliance-bulk-tag', fn($req) => Limit::perMinute(10)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('compliance-report-generate', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));

        // Developer portal — 60/min general, create 20/min, delete 20/min
        RateLimiter::for('developer-portal', function ($request) {
            return Limit::perMinute(60)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('developer-portal-create', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });
        RateLimiter::for('developer-portal-delete', function ($request) {
            return Limit::perMinute(20)->by($request->user()?->id ?: $request->ip());
        });

        // Public API surface (v1/events + graphql) — 100/min per API key
        RateLimiter::for('public-api', function ($request) {
            $apiKey = $request->attributes->get('api_key');

            return Limit::perMinute(100)->by($apiKey?->id ?: $request->ip());
        });

        // PRD 296: each preference GET has its own 20/min bucket.
        RateLimiter::for('accessibility-preference-read', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('language-preference-read', fn($req) => Limit::perMinute(20)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('accessibility-preference-update', fn($req) => Limit::perMinute(10)->by($req->user()?->id ?: $req->ip()));
        RateLimiter::for('language-preference-update', fn($req) => Limit::perMinute(5)->by($req->user()?->id ?: $req->ip()));

        Event::observe(EventObserver::class);
        Ticket::observe(TicketObserver::class);
        PricingWindow::observe(PricingWindowObserver::class);
        \App\Models\AnalyticsSalesTimeline::observe(\App\Observers\AnalyticsSalesTimelineObserver::class);
        \App\Features\Fraud\Models\FraudEvent::observe(\App\Observers\FraudEventObserver::class);
        \App\Features\Payouts\Models\Payout::observe(\App\Observers\PayoutObserver::class);
        \App\Models\AuditLog::observe(\App\Observers\AuditLogObserver::class);
        \App\Features\Checkout\Models\Payment::observe(\App\Observers\PaymentObserver::class);
        \App\Models\User::observe(\App\Observers\UserObserver::class);

        // Developer webhooks: domain changes fan out to subscribed endpoints.
        $webhookObserver = \App\Features\ApiKeys\Observers\WebhookEventObserver::class;
        \App\Features\Checkout\Models\Order::observe($webhookObserver);
        \App\Features\Checkout\Models\Order::observe(\App\Features\Checkout\Observers\OrderPricingWindowObserver::class);
        Ticket::observe($webhookObserver);
        \App\Features\Checkout\Models\Payment::observe($webhookObserver);
        \App\Features\Refunds\Models\RefundRequest::observe($webhookObserver);
        Event::observe($webhookObserver);

        // Startup health check: verify critical tables exist to catch missing
        // migrations early instead of failing with 500s on first request.
        // Only run on HTTP requests, not during artisan commands (migrate, queue, etc.)
        if (!$this->app->runningInConsole()) {
            try {
            $criticalTables = ['events', 'ticket_tiers', 'audit_logs', 'users', 'organizers', 'sessions', 'password_reset_tokens'];
            $missing = [];
            foreach ($criticalTables as $table) {
                if (!Schema::hasTable($table)) {
                    $missing[] = $table;
                }
            }

            if ($missing !== []) {
                \Illuminate\Support\Facades\Log::warning('Critical database tables missing', [
                    'missing_tables' => $missing,
                    'migrations_pending' => true,
                ]);
            }
        } catch (\Throwable $e) {
            // If the DB connection itself is down, we can't check tables.
            \Illuminate\Support\Facades\Log::error('Startup health check failed: database connection error', [
                'error' => $e->getMessage(),
            ]);
        }
    }
    }
}
