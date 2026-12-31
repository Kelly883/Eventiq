<?php

use Illuminate\Support\Facades\Schedule;

Schedule::command('audit:prune')->dailyAt('02:15')->withoutOverlapping();

// #70: CSP aggregate retention (90 days since last seen).
Schedule::call(function () {
    if (\Illuminate\Support\Facades\Schema::hasTable('csp_violation_reports')) {
        \Illuminate\Support\Facades\DB::table('csp_violation_reports')
            ->where('last_seen_at', '<', now()->subDays(90))->delete();
    }
})->dailyAt('02:20')->name('prune:csp-reports')->withoutOverlapping();

// Prune expired password reset tokens. Keep 7 days after expiry for audit,
// then delete. Without this the table grows unbounded (one row per forgot).
// Matches the `DELETE FROM password_reset_tokens WHERE expiresAt < NOW()-7d`.
Schedule::call(function () {
    \App\Models\PasswordResetToken::where('expiresAt', '<', now()->subDays(7))->delete();
})->dailyAt('03:00')->name('prune:password-reset-tokens')->withoutOverlapping();

// Also prune orphaned expired active tokens daily at 03:05 (1h expiry + 7d retention)
// to keep the idx_prt_hash_used_expires index lean. This is idempotent.
Schedule::call(function () {
    // Delete tokens that are both expired and used (already consumed) older than 1 day
    // to keep table small, but keep unused expired for 7d for forensics.
    \App\Models\PasswordResetToken::where('expiresAt', '<', now()->subDay())
        ->whereNotNull('usedAt')
        ->delete();
})->dailyAt('03:05')->name('prune:used-reset-tokens')->withoutOverlapping();

/*
|--------------------------------------------------------------------------
| Ticketing / checkout maintenance
|--------------------------------------------------------------------------
| These MUST be registered here and not in app/Console/Kernel.php.
| This app runs Laravel 11 (v11.55.1), whose console kernel is
| Illuminate\Foundation\Console\Kernel; the framework never resolves
| App\Console\Kernel, so anything scheduled in its schedule() method is
| silently dropped. Verify with `php artisan schedule:list`.
*/

// Invalidate expired QR codes so stale scans cannot be replayed forever.
Schedule::command('tickets:expire-qr-codes')->daily();

// Drop push devices that have not been used recently (keeps fan-out cheap).
Schedule::command('push:prune-inactive')->daily();

// NOTE: `auth:prune-expired-tokens --days=7` is intentionally NOT scheduled.
// It deletes exactly the same rows (PasswordResetToken where expiresAt < now
// -7d) as the `prune:password-reset-tokens` closure above, so running both
// would double the work for no benefit. The command remains available for
// manual/backfill runs.

// Expire pending orders older than the configured threshold (default 1 hour).
// Without this, abandoned checkouts hold reserved inventory indefinitely.
Schedule::job(new \App\Jobs\ExpirePendingOrders())
    ->everyFiveMinutes()
    ->name('checkout:expire-pending-orders')
    ->withoutOverlapping();

/*
|--------------------------------------------------------------------------
| Payment / refund reconciliation
|--------------------------------------------------------------------------
| Safety net for webhook deliveries that were missed, rejected, or that
| arrived before the order existed locally. Both commands are idempotent -
| they never issue tickets for an order that already has them.
*/

// Detect payments that succeeded at the gateway but never reconciled locally.
// Lookback comes from config('payment.reconcile.lookback_hours')
// (PAYMENT_RECONCILE_LOOKBACK_HOURS, default 720h/30d): the old fixed
// 72h window permanently stranded payments unresolved for longer
// than that. This command supersedes the removed
// ReconcileStalePaymentsJob, whose gateway/status matching never
// matched (enum vs string, gateway matched against payment
// statuses) and which lacked this command's amount/currency checks
// and order fulfilment.
Schedule::command('payments:reconcile')
    ->everySixHours()
    ->name('payments:reconcile')
    ->withoutOverlapping();

// Detect refunds issued at the gateway that have no local refund record.
// No --hours override: the command default is the refund-relevant
// lookback (config payment.reconcile.refund_lookback_hours, 90d) —
// the old 12h created_at window missed every refund of an older order.
Schedule::command('refunds:reconcile')
    ->twiceDaily()
    ->name('refunds:reconcile')
    ->withoutOverlapping();

// Settlement generation: daily run settles the last completed period
// per policy frequency (hold days respected). Idempotent — re-runs
// and overlapping periods never double-pay (see SettlementService).
Schedule::command('payouts:generate-settlements')
    ->dailyAt('04:00')
    ->name('payouts:generate-settlements')
    ->withoutOverlapping();

// Reconcile stale processing payouts (gateway polling; no transfer
// webhooks) and auto-dispatch approved settlements when
// PAYOUTS_AUTO_DISPATCH is enabled.
Schedule::command('payouts:sweep')
    ->everyFifteenMinutes()
    ->name('payouts:sweep')
    ->withoutOverlapping();

// Event reminders for ticket holders (24h window, deduped per
// user+event, so hourly runs never duplicate).
Schedule::command('notifications:event-reminders --hours=24')
    ->hourly()
    ->name('notifications:event-reminders')
    ->withoutOverlapping();

// Favorites of deleted events are pruned on read too; this sweep
// covers users who never open their favorites again.
Schedule::command('favorites:prune-orphans')
    ->dailyAt('03:30')
    ->name('favorites:prune-orphans')
    ->withoutOverlapping();

// Ticket delivery retry sweep: due pending/failed DeliveryEvents
// (attempts remaining) are re-dispatched; blocked tickets skipped.
Schedule::job(new \App\Features\Delivery\Jobs\RetryFailedDeliveryJob())
    ->everyFiveMinutes()
    ->name('delivery:retry-failed')
    ->withoutOverlapping();

// PRD 212: due compliance report schedules become generations hourly.
Schedule::command('compliance:run-scheduled-reports')
    ->hourly()
    ->name('compliance:run-scheduled-reports')
    ->withoutOverlapping();
