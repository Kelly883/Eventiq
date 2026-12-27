<?php

namespace App\Console\Commands;

use App\Features\Payment\Support\GatewayResponseRedactor;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * One-off scrub of historical gateway payloads written before
 * write-time redaction existed: payments.gateway_response,
 * transactions.gateway_response and
 * refund_requests.payment_gateway_response can contain chargeable
 * secrets (Paystack authorization_code, Flutterwave card.token).
 * Follows the audit:scrub-sensitive pattern (--dry-run to size it,
 * chunked rewrite, malformed legacy JSON left untouched).
 */
class ScrubGatewayResponses extends Command
{
    protected $signature = 'payments:scrub-gateway-response
        {--dry-run : Report rows that would change without writing}
        {--chunk=500 : Rows per batch}';

    protected $description = 'Redact chargeable secrets (authorization_code, card token) from stored gateway responses.';

    /** @var array<string, string> table => JSON column */
    private const TARGETS = [
        'payments' => 'gateway_response',
        'transactions' => 'gateway_response',
        'refund_requests' => 'payment_gateway_response',
    ];

    public function handle(): int
    {
        $dryRun = (bool) $this->option('dry-run');
        $chunk = max(1, (int) $this->option('chunk'));
        $scanned = 0;
        $changed = 0;

        foreach (self::TARGETS as $table => $column) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, $column)) {
                continue;
            }

            DB::table($table)->whereNotNull($column)->orderBy('id')
                ->chunk($chunk, function ($rows) use ($table, $column, $dryRun, &$scanned, &$changed) {
                    foreach ($rows as $row) {
                        $scanned++;
                        $raw = $row->{$column};
                        $decoded = is_string($raw) ? json_decode($raw, true) : $raw;
                        if (! is_array($decoded)) {
                            continue; // malformed/legacy scalar: leave untouched
                        }
                        if (! GatewayResponseRedactor::needsRedaction($decoded)) {
                            continue;
                        }
                        $changed++;
                        if (! $dryRun) {
                            DB::table($table)->where('id', $row->id)->update([
                                $column => json_encode(
                                    GatewayResponseRedactor::redact($decoded),
                                    JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES
                                ),
                            ]);
                        }
                    }
                });
        }

        $this->info($dryRun
            ? "Dry run: scanned {$scanned} row(s); {$changed} row(s) would be scrubbed."
            : "Scrubbed {$changed} row(s) of {$scanned} scanned.");

        return self::SUCCESS;
    }
}
