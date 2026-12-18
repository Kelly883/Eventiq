<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class PaymentReconciliationWindowTest extends TestCase
{
    use RefreshDatabase;

    private function strandedPayment(): array
    {
        $user = User::factory()->create();
        $organizerUser = User::factory()->create();
        $event = Event::factory()->create([
            'organizer_id' => $organizerUser->organizer()->create(['displayName' => 'Org'])->id,
            'status' => 'published',
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'price' => 5000, 'quantity' => 10, 'sold_count' => 0,
        ]);
        $order = Order::create([
            'user_id' => $user->id, 'event_id' => $event->id, 'status' => 'pending',
            'total_amount' => 5000, 'currency' => 'NGN', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'ord_stranded',
        ]);
        $order->items()->create(['ticket_tier_id' => $tier->id, 'quantity' => 1, 'unit_price' => 5000]);
        $payment = Payment::create([
            'order_id' => $order->id, 'user_id' => $user->id, 'event_id' => $event->id,
            'payment_intent_id' => 'ref_stranded', 'gateway_reference' => 'ref_stranded',
            'amount' => 5000, 'currency' => 'NGN', 'status' => 'pending', 'gateway' => 'paystack',
        ]);
        // Stranded well beyond the old 72h scheduled window.
        DB::table('payments')->where('id', $payment->id)
            ->update(['created_at' => now()->subDays(10), 'updated_at' => now()->subDays(10)]);

        return [$order, $payment];
    }

    private function fakePaystackSuccess(): void
    {
        Http::fake(['api.paystack.co/transaction/verify/*' => Http::response([
            'status' => true, 'message' => 'ok',
            'data' => ['id' => 777, 'status' => 'success', 'amount' => 500000, 'currency' => 'NGN', 'reference' => 'ref_stranded'],
        ])]);
    }

    public function test_default_window_reconciles_payment_stranded_beyond_72_hours(): void
    {
        $this->fakePaystackSuccess();
        [$order, $payment] = $this->strandedPayment();

        $exit = Artisan::call('payments:reconcile');

        $this->assertSame(0, $exit);
        $this->assertSame('success', $payment->fresh()->status->value);
        $this->assertSame('completed', $order->fresh()->status);
        $this->assertDatabaseCount('tickets', 1);
    }

    public function test_lookback_window_is_configurable(): void
    {
        config(['payment.reconcile.lookback_hours' => 1]);
        $this->fakePaystackSuccess();
        [, $payment] = $this->strandedPayment();

        Artisan::call('payments:reconcile');

        $this->assertSame('pending', $payment->fresh()->status->value);
        Http::assertNothingSent();
    }

    public function test_dead_reconcile_job_is_removed_in_favour_of_command(): void
    {
        // autoload=false: a stale local classmap must not fatal here;
        // the file itself is the source of truth for removal.
        $this->assertFalse(class_exists('App\\Features\\Payment\\Jobs\\ReconcileStalePaymentsJob', false));
        $this->assertFileDoesNotExist(app_path('Features/Payment/Jobs/ReconcileStalePaymentsJob.php'));
    }
}
