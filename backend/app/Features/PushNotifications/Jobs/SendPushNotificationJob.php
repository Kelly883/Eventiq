<?php

namespace App\Features\PushNotifications\Jobs;

use App\Features\PushNotifications\Services\PushNotificationService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

/**
 * Dispatched so push sends don't block the API response (per Step 46's
 * requirement) - runs on QUEUE_CONNECTION (defaults to 'database', see
 * config/queue.php and the jobs table migration).
 */
class SendPushNotificationJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;

    public function __construct(
        public string $userId,
        public string $title,
        public string $body,
        public array $data = [],
        // Notification type for preference enforcement
        // (e.g. 'order_confirmation'); inferred from $data when null.
        public ?string $type = null,
        // Only for explicit test sends; regular notifications must
        // respect the user's DeliveryPreferences.
        public bool $bypassPreferences = false,
    ) {
    }

    public function handle(PushNotificationService $pushNotificationService): void
    {
        $result = $pushNotificationService->sendToUser(
            $this->userId,
            $this->title,
            $this->body,
            $this->data,
            type: $this->type,
            bypassPreferences: $this->bypassPreferences,
        );

        if ($result['sent'] === 0 && $result['failed'] > 0) {
            Log::warning('SendPushNotificationJob: all sends failed', ['user_id' => $this->userId, 'result' => $result]);
        }

        if (($result['skipped'] ?? 0) > 0) {
            Log::info('SendPushNotificationJob: sends skipped by preferences', ['user_id' => $this->userId, 'result' => $result]);
        }
    }
}
