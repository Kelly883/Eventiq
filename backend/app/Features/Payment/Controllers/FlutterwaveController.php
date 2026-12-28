<?php

namespace App\Features\Payment\Controllers;

use App\Features\Payment\Jobs\ProcessFlutterwaveWebhookJob;
use App\Features\Payment\Services\FlutterwaveService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

class FlutterwaveController
{
    public function __construct(private FlutterwaveService $flutterwave)
    {
    }

    public function webhook(Request $request)
    {
        $signature = $request->header('verif-hash', '');

        if (! $this->flutterwave->verifyWebhookSignature($signature)) {
            Log::warning('Flutterwave webhook rejected: invalid signature', [
                'ip' => $request->ip(),
            ]);

            return response()->json(['message' => 'Invalid signature'], 401);
        }

        // Process synchronously first: prod has no queue worker
        // (frontend+backend only), so a merely-queued webhook job
        // strands paid orders pending forever (2026-12-28). On
        // failure, queue as backup AND return 502 so the gateway
        // redelivers — processing is idempotent.
        try {
            ProcessFlutterwaveWebhookJob::dispatchSync($request->all());
        } catch (\Throwable $e) {
            Log::error('ProcessFlutterwaveWebhookJob synchronous processing failed; queueing + asking gateway to retry', [
                'error' => $e->getMessage(),
            ]);
            ProcessFlutterwaveWebhookJob::dispatch($request->all());

            return response()->json(['message' => 'Processing failed - retry'], 502);
        }

        return response()->json(['received' => true]);
    }
}
