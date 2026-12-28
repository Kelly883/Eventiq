<?php
namespace Tests\Feature;
use App\Features\ApiKeys\Services\WebhookHttpClient;
use App\Features\Checkout\Models\Ticket;
use App\Features\Checkout\Services\RefundWebhookService;
use App\Features\QRCodeTicketing\Services\QRCodeService;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;
class SecurityAudit20261228Test extends TestCase {
    public function test_webhook_nonstandard_port_rejected(): void {
        $r = (new WebhookHttpClient())->validateUrl('https://example.com:2379/hook', false);
        $this->assertFalse($r['ok']);
    }
    public function test_flutterwave_refund_comment_reference_parsed(): void {
        $m = new \ReflectionMethod(RefundWebhookService::class, 'refundReference');
        $m->setAccessible(true);
        $this->assertSame('rfnd-abc', $m->invoke(null, ['data'=>['comment'=>'rfnd-abc duplicate']], 'flutterwave'));
    }
    public function test_qr_not_written_to_public_disk(): void {
        Storage::fake('public');
        $t = new Ticket(); $t->id = '00000000-0000-4000-8000-000000000001'; $t->event_id = 1;
        app(QRCodeService::class)->generateForTicket($t);
        Storage::disk('public')->assertMissing("qrcodes/ticket_{$t->id}_qr.svg");
    }
    public function test_admin_setup_fails_closed_in_production_without_token(): void {
        config(['setup.setup_token' => null]);
        $this->app->detectEnvironment(fn () => 'production');
        $c = app(\App\Http\Controllers\AdminSetupController::class);
        $m = new \ReflectionMethod($c, 'setupTokenAccepted'); $m->setAccessible(true);
        $this->assertFalse($m->invoke($c, request()));
    }
}
