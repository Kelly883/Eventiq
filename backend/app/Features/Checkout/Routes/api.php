<?php

use App\Features\Checkout\Http\Controllers\CartController;
use App\Features\Checkout\Http\Controllers\CheckoutController;
use App\Features\Checkout\Http\Controllers\MyTicketsController;
use App\Features\Checkout\Http\Controllers\OrderController;
use App\Features\Checkout\Http\Controllers\TicketController;
use App\Features\Checkout\Http\Controllers\WebhookController;
use Illuminate\Support\Facades\Route;

// Webhook is intentionally unauthenticated (called by the payment
// provider, not a logged-in user) - signature verification inside the
// controller is what actually protects it.
//
// Rate limited to prevent flood attacks and gateway verification API
// exhaustion from spoofed requests.
Route::post('/webhooks/payment-provider', [WebhookController::class, 'handle'])->middleware('throttle:webhooks');

// Cart verification is guest-safe: buyers price a cart before creating
// an account. It returns only server-priced lines for the caller's own
// cart (no account data), is throttled, and uses the user when a bearer
// token happens to be present (max_per_customer held-ticket counting).
Route::post('/cart/verify', [CartController::class, 'verify'])
    ->middleware(['bearer.optional', 'throttle:cart-verify']);

Route::middleware('bearer')->group(function () {
    Route::get('/cart', [CartController::class, 'index'])->middleware('throttle:60,1');
    Route::put('/cart', [CartController::class, 'update'])->middleware('throttle:60,1');
    Route::post('/checkout/create-payment-intent', [CheckoutController::class, 'createPaymentIntent'])->middleware('throttle:checkout-create');
    Route::get('/orders/{orderId}', [OrderController::class, 'show'])->middleware('throttle:order-show');
    // GET /my-tickets is registered once in routes/api.php with
    // throttle:my-tickets (a duplicate here was dead/shadowed).

    // PRD: checkout_endpoint_get_tickets / delivery_endpoint_ticket_status /
    // delivery_endpoint_resend_ticket. Note /orders/{orderId}/tickets (the PRD
    // per-order variant) is intentionally not added here -- the per-order
    // route would collide with /tickets/{identifier} above.
    Route::get('/tickets', [TicketController::class, 'index'])->middleware('throttle:60,1');
    Route::get('/tickets/{identifier}', [TicketController::class, 'show'])->middleware('throttle:60,1');
    Route::post('/tickets/{identifier}/resend-email', [TicketController::class, 'resendEmail'])->middleware('throttle:delivery-resend');
    Route::post('/tickets/{identifier}/resend-sms', [TicketController::class, 'resendSms'])->middleware('throttle:delivery-resend');
    Route::post('/tickets/{identifier}/resend-dashboard', [TicketController::class, 'resendDashboard'])->middleware('throttle:delivery-resend');
    Route::post('/tickets/{identifier}/wallet-pass', [TicketController::class, 'walletPass']);
    Route::get('/tickets/{identifier}/wallet-pass/download', [TicketController::class, 'downloadWalletPass'])->middleware('throttle:10,1');
});
