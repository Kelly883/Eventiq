<?php

namespace App\Services;

use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;

/**
 * Wraps ticket delivery across email, SMS, and in-app dashboard channels.
 * Used by App\Features\Delivery\Jobs\SendTicketDeliveryJob.
 *
 * Not built on "bam-ticketing-sdk" - see config/ticket-delivery.php for
 * why (that package doesn't exist for PHP). Email uses Laravel's Mail
 * facade directly; SMS uses Termii's or BulkSMS Nigeria's REST API
 * via the HTTP client, selected by TICKET_DELIVERY_SMS_PROVIDER.
 */
class TicketDeliveryService
{
    /**
     * Send a ticket by email. $attachmentPath, if given, should be an
     * absolute path to a generated PDF/ticket file.
     */
    public function sendViaEmail(string $toEmail, string $subject, string $body, ?string $attachmentPath = null, ?string $templateType = null, array $templateVariables = []): bool
    {
        // Active DB template for the type wins over the caller's
        // hardcoded subject/body; absent/inactive = hardcoded fallback.
        $rendered = null;
        if ($templateType) {
            try {
                $rendered = \App\Features\EmailNotifications\Services\TemplateResolver::renderEmail($templateType, $templateVariables);
            } catch (\Throwable) {
                $rendered = null;
            }
        }
        try {
            if ($rendered) {
                Mail::send([], [], function ($message) use ($toEmail, $rendered, $attachmentPath) {
                    $message->to($toEmail)
                        ->subject($rendered['subject'])
                        ->from(
                            $rendered['from_email'] ?: config('ticket-delivery.email.from_address'),
                            $rendered['from_name'] ?: config('ticket-delivery.email.from_name')
                        )
                        ->html($rendered['html']);
                    if ($attachmentPath && is_file($attachmentPath)) {
                        $message->attach($attachmentPath);
                    }
                });

                return true;
            }
            Mail::raw($body, function ($message) use ($toEmail, $subject, $attachmentPath) {
                $message->to($toEmail)
                    ->subject($subject)
                    ->from(
                        config('ticket-delivery.email.from_address'),
                        config('ticket-delivery.email.from_name')
                    );

                if ($attachmentPath && is_file($attachmentPath)) {
                    $message->attach($attachmentPath);
                }
            });

            return true;
        } catch (\Throwable $e) {
            Log::error('TicketDeliveryService::sendViaEmail failed: ' . $e->getMessage());

            return false;
        }
    }

    /**
     * Whether the active SMS provider has everything it needs to send:
     * its own API key/token plus the shared approved sender ID. The
     * phone-verification endpoints gate on this and 501 honestly when
     * it is false - there is no fake-verification fallback.
     */
    public static function smsConfigured(): bool
    {
        if (empty(config('ticket-delivery.sms.sender_id'))) {
            return false;
        }

        return match (self::smsProvider()) {
            'bulksms' => ! empty(config('ticket-delivery.sms.bulksms.api_key')),
            'termii' => ! empty(self::termiiApiKey()),
            default => false,
        };
    }

    private static function smsProvider(): string
    {
        return strtolower(trim((string) config('ticket-delivery.sms.provider', 'termii')));
    }

    private static function termiiApiKey(): ?string
    {
        // Nested key wins; the legacy flat key stays honoured so
        // existing envs/tests setting sms.api_key keep working.
        return config('ticket-delivery.sms.termii.api_key')
            ?: config('ticket-delivery.sms.api_key');
    }

    /**
     * Send an SMS (OTP / ticket notification) via the configured
     * provider: Termii by default, BulkSMS Nigeria when
     * TICKET_DELIVERY_SMS_PROVIDER=bulksms.
     */
    public function sendViaSms(string $toPhone, string $message): array
    {
        return match (self::smsProvider()) {
            'bulksms' => $this->sendViaBulkSms($toPhone, $message),
            'termii' => $this->sendViaTermii($toPhone, $message),
            default => $this->unknownSmsProvider(),
        };
    }

    private function unknownSmsProvider(): array
    {
        Log::warning('TicketDeliveryService::sendViaSms skipped - unknown SMS provider configured.');

        return ['sent' => false, 'reason' => 'unknown_provider'];
    }

    /**
     * Termii. Docs: https://developers.termii.com/messaging-api
     */
    private function sendViaTermii(string $toPhone, string $message): array
    {
        $apiKey = self::termiiApiKey();

        if (! $apiKey || empty(config('ticket-delivery.sms.sender_id'))) {
            Log::warning('TicketDeliveryService::sendViaSms skipped - TERMII_API_KEY / sender ID not configured.');

            return ['sent' => false, 'reason' => 'not_configured'];
        }

        $baseUrl = rtrim((string) (config('ticket-delivery.sms.termii.base_url')
            ?: config('ticket-delivery.sms.base_url')), '/');

        try {
            $response = Http::asJson()->post("{$baseUrl}/api/sms/send", [
                'api_key' => $apiKey,
                'to' => $toPhone,
                'from' => config('ticket-delivery.sms.sender_id'),
                'sms' => $message,
                'type' => 'plain',
                'channel' => config('ticket-delivery.sms.termii.channel')
                    ?: config('ticket-delivery.sms.channel', 'dnd'),
            ]);

            if ($response->failed()) {
                Log::error('Termii SMS send failed: ' . 'status '.$response->status());

                return ['sent' => false, 'reason' => 'provider_error'];
            }

            return ['sent' => true, 'message_id' => $response->json('message_id')];
        } catch (\Throwable $e) {
            Log::error('TicketDeliveryService::sendViaSms exception: ' . $e->getMessage());

            return ['sent' => false, 'reason' => 'exception'];
        }
    }

    /**
     * BulkSMS Nigeria. Bearer-token API; the corporate gateway is the
     * transactional route required for OTPs to reach DND-listed
     * numbers, and it needs an approved corporate sender ID.
     * Docs: https://www.bulksmsnigeria.com/app/api/docs
     */
    private function sendViaBulkSms(string $toPhone, string $message): array
    {
        $apiKey = config('ticket-delivery.sms.bulksms.api_key');
        $senderId = config('ticket-delivery.sms.sender_id');

        if (! $apiKey || empty($senderId)) {
            Log::warning('TicketDeliveryService::sendViaSms skipped - BULKSMS_NIGERIA_API_KEY / sender ID not configured.');

            return ['sent' => false, 'reason' => 'not_configured'];
        }

        $baseUrl = rtrim((string) config(
            'ticket-delivery.sms.bulksms.base_url',
            'https://www.bulksmsnigeria.com'
        ), '/');

        // BulkSMS Nigeria expects international format without the
        // leading '+' (234...), unlike the +234... form stored here.
        $recipient = ltrim(preg_replace('/[\s\-()]/', '', $toPhone) ?? $toPhone, '+');

        try {
            $response = Http::withToken($apiKey)
                ->acceptJson()
                ->asJson()
                ->timeout(15)
                ->post("{$baseUrl}/api/v2/sms", [
                    'from' => $senderId,
                    'to' => $recipient,
                    'body' => $message,
                    'gateway' => config('ticket-delivery.sms.bulksms.gateway', 'direct-corporate'),
                ]);

            if ($response->failed() || ! $this->bulkSmsAccepted($response->json())) {
                // Status only - never log the token, phone or body.
                Log::error('BulkSMS Nigeria SMS send failed: status '.$response->status());

                return ['sent' => false, 'reason' => 'provider_error'];
            }

            return ['sent' => true, 'message_id' => $this->bulkSmsMessageId($response->json())];
        } catch (\Throwable $e) {
            Log::error('TicketDeliveryService::sendViaSms exception: ' . $e->getMessage());

            return ['sent' => false, 'reason' => 'exception'];
        }
    }

    /**
     * BulkSMS Nigeria can return HTTP 200 with an error payload, so a
     * 2xx alone is not proof of acceptance: require an explicit
     * success status/code, or a message id in the payload. Anything
     * ambiguous is reported as a provider error so OTP callers fail
     * honestly instead of telling the user a code is on its way.
     */
    private function bulkSmsAccepted(mixed $payload): bool
    {
        if (! is_array($payload)) {
            return false;
        }

        $status = $payload['status'] ?? null;
        if (is_string($status)) {
            return in_array(strtolower(trim($status)), ['success', 'successful', 'ok', 'sent'], true);
        }
        if (is_bool($status)) {
            return $status;
        }

        $code = $payload['code'] ?? null;
        if ($code !== null) {
            return in_array($code, [0, '0', 200, '200', 201, '201'], true);
        }

        return $this->bulkSmsMessageId($payload) !== null;
    }

    private function bulkSmsMessageId(mixed $payload): mixed
    {
        if (! is_array($payload)) {
            return null;
        }

        return $payload['message_id']
            ?? $payload['id']
            ?? ($payload['data']['message_id'] ?? null)
            ?? ($payload['data']['id'] ?? null);
    }

    /**
     * Record an in-app/dashboard delivery notification. Guards against
     * the delivery_events table not having real columns yet (currently
     * just id + timestamps in this repo's migration) - logs and reports
     * unchecked rather than silently writing nothing or crashing.
     */
    public function sendViaDashboard(string|int $userId, string $ticketReference, array $payload = []): array
    {
        if (! Schema::hasTable('delivery_events') || ! Schema::hasColumn('delivery_events', 'user_id')) {
            Log::warning('TicketDeliveryService::sendViaDashboard skipped - delivery_events table/columns not available yet.', [
                'user_id' => $userId,
                'ticket_reference' => $ticketReference,
            ]);

            return ['recorded' => false, 'checked' => false];
        }

        \App\Features\Delivery\Models\DeliveryEvent::create([
            'user_id' => $userId,
            'ticket_reference' => $ticketReference,
            'channel' => 'dashboard',
            'payload' => $payload,
        ]);

        return ['recorded' => true, 'checked' => true];
    }

    /**
     * Single entry point used by delivery jobs: dispatches to the right
     * channel based on the requested method.
     */
    public function send(string $channel, array $data): array
    {
        return match ($channel) {
            'email' => ['sent' => ! empty($data['to']) && $this->sendViaEmail(
                $data['to'],
                $data['subject'] ?? 'Your ticket',
                $data['body'] ?? '',
                $data['attachment_path'] ?? null,
                $data['template_type'] ?? null,
                $data['template_variables'] ?? [],
            )],
            'sms' => empty($data['to'])
                ? ['sent' => false, 'reason' => 'no_phone_number']
                : $this->sendViaSms($data['to'], $data['message'] ?? ''),
            // When the caller already wrote the DeliveryEvent row
            // (canonical resend service), dashboard delivery is that
            // row — do not create a second one.
            'dashboard' => ! empty($data['delivery_event_id'])
                ? ['recorded' => true, 'checked' => true]
                : $this->sendViaDashboard($data['user_id'], $data['ticket_reference'], $data['payload'] ?? []),
            default => throw new \InvalidArgumentException("Unknown delivery channel: {$channel}"),
        };
    }

    /**
     * Verify a delivery-status webhook callback. This is a shared secret
     * WE define (via TICKET_DELIVERY_WEBHOOK_SECRET) and expect back from
     * whichever provider calls our webhook URL - not a documented
     * signature scheme, since Termii's public docs don't specify one for
     * SMS delivery reports the way Paystack/Flutterwave do for payments.
     */
    public function verifyWebhookSignature(string $providedSecret): bool
    {
        $configured = config('ticket-delivery.webhook_secret');

        if (! $configured || $providedSecret === '') {
            return false;
        }

        return hash_equals($configured, $providedSecret);
    }
}
