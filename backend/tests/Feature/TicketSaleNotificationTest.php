<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\OrganizerProfile\Services\OrganizerNotificationService;
use App\Mail\TicketSaleNotification;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

class TicketSaleNotificationTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // This checkout may lack storage/framework/views; point the
        // Blade compiler at a temp dir so rendering the mailable in
        // tests does not depend on local storage scaffolding.
        $compiled = sys_get_temp_dir() . '/eventiq-test-views';
        if (! is_dir($compiled)) {
            mkdir($compiled, 0777, true);
        }
        config(['view.compiled' => $compiled]);
    }

    private function makeOrder(array $organizerAttrs = []): Order
    {
        $organizerUser = User::factory()->create(['email' => 'organizer-user@eventiq.test']);
        $organizer = Organizer::factory()->create(array_merge([
            'user_id' => $organizerUser->id,
            'userId' => $organizerUser->id,
            'email' => 'organizer@eventiq.test',
            'notificationPreferences' => ['ticketSales' => true],
        ], $organizerAttrs));
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'title' => 'Lagos Live',
            'status' => 'published',
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'price' => 5000]);
        $customer = User::factory()->create(['email' => 'customer@eventiq.test']);
        $order = Order::factory()->create([
            'user_id' => $customer->id,
            'event_id' => $event->id,
            'status' => 'completed',
            'total_amount' => '10000.00',
            'currency' => 'NGN',
        ]);
        $order->items()->create([
            'ticket_tier_id' => $tier->id,
            'quantity' => 2,
            'unit_price' => 5000,
        ]);

        return $order->fresh(['event.organizer.user', 'user', 'items']);
    }

    public function test_ticket_sale_queues_email_to_organizer_without_customer_pii(): void
    {
        Mail::fake();
        $order = $this->makeOrder();

        app(OrganizerNotificationService::class)->notifyPaymentSuccess($order);

        Mail::assertQueued(TicketSaleNotification::class, function (TicketSaleNotification $mail) {
            // Audit #53: unverified profile email is bypassed;
            // sale mail goes to the organizer account email.
            $this->assertTrue($mail->hasTo('organizer-user@eventiq.test'));
            $this->assertFalse($mail->hasTo('organizer@eventiq.test'));
            $this->assertSame('Lagos Live', $mail->eventTitle);
            $this->assertSame(2, $mail->ticketCount);
            $rendered = $mail->render();
            $this->assertStringContainsString('Lagos Live', $rendered);
            $this->assertStringNotContainsString('customer@eventiq.test', $rendered);

            return true;
        });
        Mail::assertQueuedCount(1);
    }

    public function test_ticket_sale_email_respects_opt_out_preference(): void
    {
        Mail::fake();
        $order = $this->makeOrder(['notificationPreferences' => ['ticketSales' => false]]);

        app(OrganizerNotificationService::class)->notifyPaymentSuccess($order);

        Mail::assertNothingQueued();
    }

    public function test_ticket_sale_email_falls_back_to_organizer_user_email(): void
    {
        Mail::fake();
        $order = $this->makeOrder(['email' => null]);

        app(OrganizerNotificationService::class)->notifyPaymentSuccess($order);

        Mail::assertQueued(TicketSaleNotification::class, fn (TicketSaleNotification $mail) => $mail->hasTo('organizer-user@eventiq.test'));
    }
}
