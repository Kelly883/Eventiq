<?php

namespace App\Features\Payment\Controllers;

use App\Features\Payment\Jobs\ProcessPaystackWebhookJob;
use App\Features\Payment\Services\PaystackService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

class PaystackController
{
    public function __construct(private PaystackService $paystack)
    {
    }

    public function webhook(Request $request)
    {
        $signature = $request->header('x-paystack-signature', '');
        $rawPayload = $request->getContent();

        if (! $this->paystack->verifyWebhookSignature($rawPayload, $signature)) {
            // Log enough to investigate, never the signature/secret itself.
            Log::warning('Paystack webhook rejected: invalid signature', [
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
            ProcessPaystackWebhookJob::dispatchSync($request->all());
        } catch (\Throwable $e) {
            Log::error('ProcessPaystackWebhookJob synchronous processing failed; queueing + asking gateway to retry', [
                'error' => $e->getMessage(),
            ]);
            ProcessPaystackWebhookJob::dispatch($request->all());

            return response()->json(['message' => 'Processing failed - retry'], 502);
        }

        return response()->json(['received' => true]);
    }
}
