<?php
namespace Tests\Feature;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payment\Services\PaystackService;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;
/** PRD 285: checkout/payment security. Deviations: Paystack/Flutterwave
 *  (not Stripe), guest cart-verify (no account data), other-user order
 *  404 anti-enumeration, validation 422. */
class SecurityStep285Test extends TestCase
{
    use RefreshDatabase, MockeryPHPUnitIntegration;
    private User $buyer; private User $other; private TicketTier $tier;
    protected function setUp(): void
    {
        parent::setUp();
        $this->buyer=User::factory()->create(['role'=>'attendee','status'=>'active']);
        $this->other=User::factory()->create(['role'=>'attendee','status'=>'active']);
        $orgUser=User::factory()->create(['role'=>'organizer','status'=>'active']);
        $org=Organizer::factory()->create(['user_id'=>$orgUser->id]);
        $event=Event::factory()->create(['organizer_id'=>$org->id,'status'=>'published','is_public'=>true,
            'start_datetime'=>now()->addDays(10),'end_datetime'=>now()->addDays(10)->addHours(4)]);
        $this->tier=TicketTier::factory()->create(['event_id'=>$event->id,'status'=>'published',
            'is_active'=>true,'quantity'=>100,'sold_count'=>0,'price'=>5000]);
    }
    public function test_auth_and_order_ownership(): void
    {
        $order=Order::factory()->create(['user_id'=>$this->buyer->id,'event_id'=>$this->tier->event_id,'status'=>'pending']);
        $this->postJson('/api/checkout/create-payment-intent',[])->assertUnauthorized();
        $this->getJson("/api/orders/{$order->id}")->assertUnauthorized();
        $this->getJson('/api/my-tickets')->assertUnauthorized();
        // Another user's order is indistinguishable from non-existent.
        $this->actingAs($this->other,'sanctum')->getJson("/api/orders/{$order->id}")->assertNotFound();
        $this->actingAs($this->buyer,'sanctum')->getJson("/api/orders/{$order->id}")->assertOk();
        $this->actingAs($this->buyer,'sanctum')->getJson('/api/orders/not-a-uuid')->assertNotFound();
    }
    public function test_my_tickets_only_own(): void
    {
        $mine=Order::factory()->create(['user_id'=>$this->buyer->id,'event_id'=>$this->tier->event_id,'status'=>'completed']);
        Ticket::factory()->create(['order_id'=>$mine->id,'user_id'=>$this->buyer->id,'event_id'=>$this->tier->event_id,'ticket_tier_id'=>$this->tier->id]);
        $theirs=Order::factory()->create(['user_id'=>$this->other->id,'event_id'=>$this->tier->event_id,'status'=>'completed']);
        $foreign=Ticket::factory()->create(['order_id'=>$theirs->id,'user_id'=>$this->other->id,'event_id'=>$this->tier->event_id,'ticket_tier_id'=>$this->tier->id]);
        $resp=$this->actingAs($this->buyer,'sanctum')->getJson('/api/my-tickets')->assertOk();
        $this->assertStringNotContainsString((string)$foreign->id,$resp->getContent());
    }
    public function test_cart_verify_validation_and_server_total(): void
    {
        $this->postJson('/api/cart/verify',['items'=>[['ticket_tier_id'=>$this->tier->id,'quantity'=>0]]])->assertStatus(422);
        $this->postJson('/api/cart/verify',['items'=>[['ticket_tier_id'=>$this->tier->id,'quantity'=>-1]]])->assertStatus(422);
        $this->postJson('/api/cart/verify',['items'=>[['ticket_tier_id'=>999999,'quantity'=>1]]])->assertStatus(422);
        $resp=$this->postJson('/api/cart/verify',['total'=>1,'items'=>[['ticket_tier_id'=>$this->tier->id,'quantity'=>2]]])->assertOk();
        $this->assertEquals(10000,(float)$resp->json('total'));
    }
    public function test_checkout_server_total_and_no_raw_card_data(): void
    {
        $paystack=Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('initializeTransaction')->once()->andReturn([
            'authorization_url'=>'https://paystack.example/pay','access_code'=>'ac','reference'=>'ref']);
        $this->app->instance(PaystackService::class,$paystack);
        $u=$this->actingAs($this->buyer,'sanctum');
        // Raw card data must be rejected outright (PCI), never accepted/logged.
        $u->postJson('/api/checkout/create-payment-intent',[
            'event_id'=>$this->tier->event_id,'gateway'=>'paystack',
            'items'=>[['ticket_tier_id'=>$this->tier->id,'quantity'=>1]],
            'card_number'=>'4242424242424242','cvv'=>'123',
        ])->assertStatus(422);
        $this->assertDatabaseCount('orders',0);
        // Client-supplied total is ignored; server prices the cart.
        $u->postJson('/api/checkout/create-payment-intent',[
            'event_id'=>$this->tier->event_id,'gateway'=>'paystack','total'=>1,'amount'=>1,
            'items'=>[['ticket_tier_id'=>$this->tier->id,'quantity'=>2]],
        ])->assertOk();
        $this->assertDatabaseHas('orders',['user_id'=>$this->buyer->id,'status'=>'pending','total_amount'=>10000]);
    }
    public function test_webhook_signature_required(): void
    {
        $this->postJson('/api/webhooks/payment-provider',['event'=>'charge.success'])->assertStatus(400);
        $this->withHeader('x-paystack-signature','deadbeef')
            ->postJson('/api/webhooks/payment-provider',['event'=>'charge.success','data'=>['reference'=>'ord_x']])
            ->assertStatus(401);
        $this->withHeader('verif-hash','wrong')
            ->postJson('/api/webhooks/payment-provider',['event'=>'charge.completed','data'=>['tx_ref'=>'ord_x']])
            ->assertStatus(401);
    }
    public function test_checkout_rate_limit_5(): void
    {
        $u=$this->actingAs($this->buyer,'sanctum');
        for($i=0;$i<5;$i++){ $u->postJson('/api/checkout/create-payment-intent',[])->assertStatus(422); }
        $u->postJson('/api/checkout/create-payment-intent',[])->assertStatus(429);
    }
    public function test_cart_verify_rate_limit_30(): void
    {
        for($i=0;$i<30;$i++){
            $this->postJson('/api/cart/verify',['items'=>[['ticket_tier_id'=>$this->tier->id,'quantity'=>1]]])->assertOk();
        }
        $this->postJson('/api/cart/verify',['items'=>[['ticket_tier_id'=>$this->tier->id,'quantity'=>1]]])->assertStatus(429);
    }
}
