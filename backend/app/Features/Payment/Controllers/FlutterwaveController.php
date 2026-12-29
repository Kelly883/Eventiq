<?php

namespace App\Features\Payment\Controllers;

use App\Features\Checkout\Http\Controllers\WebhookController;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * Deprecated gateway-specific alias. Canonical webhook for BOTH
 * gateways is POST /api/webhooks/payment-provider. This route remains
 * only until dashboard traffic proves zero hits; it delegates to the
 * unified handler pinned to flutterwave so behaviour cannot diverge.
 */
class FlutterwaveController
{
    public function webhook(Request $request, WebhookController $unified)
    {
        Log::info('Deprecated payment webhook alias hit', [
            'gateway' => 'flutterwave',
            'route' => $request->path(),
        ]);

        return $unified->handleFlutterwave($request);
    }
}
