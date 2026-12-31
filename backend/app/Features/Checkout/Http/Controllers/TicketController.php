<?php

namespace App\Features\Checkout\Http\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;

class TicketController extends Controller
{
    /**
     * GET /api/tickets
     *
     * PRD: checkout_endpoint_get_tickets -- flat list of the authenticated
     * user's tickets for the "My Tickets" dashboard.
     */
    public function index(Request $request)
    {
        $validated = $request->validate([
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);
        $perPage = min((int) ($validated['per_page'] ?? 50), 100);

        $tickets = Ticket::with(['event', 'ticketTier', 'user', 'fraudEvents', 'refundRequests', 'order.fraudEvents'])
            ->forUser($request->user()->id)
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->paginate($perPage);

        // Batch delivery history + refund policies: no per-ticket queries.
        $deliveries = DeliveryEvent::whereIn('ticket_id', $tickets->pluck('id'))
            ->orderByDesc('created_at')->orderByDesc('id')->get()->groupBy('ticket_id');
        $policies = \App\Features\Refunds\Models\RefundPolicy::whereIn('event_id', $tickets->pluck('event_id')->unique())
            ->where('is_active', true)->orderByDesc('created_at')->get()->groupBy('event_id')
            ->map(fn ($group) => $group->first());

        return response()->json([
            'data' => collect($tickets->items())->map(
                fn (Ticket $t) => $this->toTicketArray($t, $deliveries->get($t->id, collect()), $policies->get($t->event_id))
            )->values(),
            'meta' => [
                'current_page' => $tickets->currentPage(),
                'last_page' => $tickets->lastPage(),
                'per_page' => $tickets->perPage(),
                'total' => $tickets->total(),
            ],
        ]);
    }

    /**
     * GET /api/tickets/{identifier}
     *
     * PRD: delivery_endpoint_ticket_status + checkout single-ticket endpoint.
     * The identifier may be the UUID id OR the human ticket_id reference code.
     * Pages read response.data as the ticket object (no resource envelope).
     */
    public function show(Request $request, string $identifier)
    {
        $ticket = $this->resolveTicket($identifier);

        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found'], 404);
        }

        $this->authorizeTicketAccess($ticket, $request->user());

        return response()->json($this->toTicketArray($ticket));
    }

    /**
     * POST /api/tickets/{identifier}/resend-{email|sms|dashboard}
     * PRD: delivery_endpoint_resend_ticket. Records a DeliveryEvent audit row
     * and dispatches through TicketDeliveryService (single provider path).
     */
    // Route-bound channel variants: the routes carry no {channel}
    // parameter, so each endpoint binds its channel explicitly.
    public function resendEmail(Request $request, string $identifier)
    {
        return $this->resend($request, $identifier, 'email');
    }

    public function resendSms(Request $request, string $identifier)
    {
        return $this->resend($request, $identifier, 'sms');
    }

    public function resendDashboard(Request $request, string $identifier)
    {
        return $this->resend($request, $identifier, 'dashboard');
    }

    public function resend(Request $request, string $identifier, string $channel)
    {
        if (! in_array($channel, ['email', 'sms', 'dashboard'])) {
            return response()->json(['message' => "Unsupported delivery channel: {$channel}"], 422);
        }

        $ticket = $this->resolveTicket($identifier);

        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found'], 404);
        }

        $this->authorizeTicketAccess($ticket, $request->user());

        // Canonical guarded resend: void/fraud/refund/preference
        // gates, pending DeliveryEvent, job actually dispatched.
        // 'pending' means queued — provider outcome lands on the
        // delivery event, never a fabricated success.
        $result = app(\App\Features\Delivery\Services\TicketResendService::class)
            ->resend($ticket, $channel, $request->input('recipient'), $request->user());

        if (! $result['ok']) {
            return response()->json([
                'message' => $result['message'],
                'reason' => $result['reason'],
            ], $result['http']);
        }

        $event = $result['event'];

        return response()->json(['data' => [
            'success' => true,
            'channel' => $channel,
            'status' => $event->status,
            'delivery_event_id' => $event->id,
            'next_retry_at' => $event->next_retry_at?->toDateTimeString(),
        ]]);
    }

    /**
     * POST /api/tickets/{identifier}/wallet-pass
     *
     * PRD 204: Apple Wallet passes must be PKCS#7-signed with a Pass
     * Type ID certificate. Without owner-provisioned signing material
     * (config/wallet.php) this answers 501 wallet_not_configured —
     * the previous unsigned .pkpass was rejected by Apple, so serving
     * it claimed a wallet feature that did not work. Google Wallet
     * likewise needs an issuer account + service-account key and is
     * not offered until provisioned.
     */
    public function walletPass(Request $request, string $identifier)
    {
        $ticket = $this->resolveTicket($identifier);

        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found'], 404);
        }

        $this->authorizeTicketAccess($ticket, $request->user());

        // Valid-status gate via qrPayloadForOwner(): refunded /
        // cancelled / void / purged / checked-in / fraud-held
        // tickets get no wallet pass (previously refunded/cancelled
        // passes embedded the raw QR payload).
        if ($ticket->qrPayloadForOwner() === null) {
            return response()->json([
                'message' => 'Cannot generate wallet pass for this ticket.',
                'reason' => 'ticket_blocked',
            ], 403);
        }

        if (! $this->walletSigningConfigured()) {
            return $this->walletNotConfigured();
        }

        return response()->json([
            'data' => [
                'passUrl' => rtrim((string) config('app.url'), '/') . "/api/tickets/{$ticket->id}/wallet-pass/download",
                'passType' => 'eventTicket',
            ],
        ]);
    }

    private function walletNotConfigured()
    {
        return response()->json([
            'message' => 'Wallet passes are not set up yet. Download the ticket PDF or add it to your calendar instead.',
            'reason' => 'wallet_not_configured',
        ], 501);
    }

    private function walletSigningConfigured(): bool
    {
        $apple = config('wallet.apple', []);
        foreach (['pass_type_identifier', 'team_identifier', 'certificate_path', 'private_key_path', 'wwdr_certificate_path', 'icon_path'] as $key) {
            if (empty($apple[$key])) {
                return false;
            }
        }
        foreach (['certificate_path', 'private_key_path', 'wwdr_certificate_path', 'icon_path'] as $key) {
            if (! is_readable($apple[$key])) {
                return false;
            }
        }

        return true;
    }

    /**
     * GET /api/tickets/{identifier}/wallet-pass/download
     *
     * Builds a signed .pkpass (pass.json + icon.png + manifest.json +
     * PKCS#7 signature) when signing is configured; 501 otherwise.
     */
    public function downloadWalletPass(Request $request, string $identifier)
    {
        $ticket = $this->resolveTicket($identifier);

        if (! $ticket) {
            return response()->json(['message' => 'Ticket not found'], 404);
        }

        $this->authorizeTicketAccess($ticket, $request->user());

        if ($ticket->qrPayloadForOwner() === null) {
            return response()->json([
                'message' => 'Cannot generate wallet pass for this ticket.',
                'reason' => 'ticket_blocked',
            ], 403);
        }

        if (! $this->walletSigningConfigured()) {
            return $this->walletNotConfigured();
        }

        $apple = config('wallet.apple');
        $tempDir = sys_get_temp_dir() . '/pass_' . $ticket->id . '_' . bin2hex(random_bytes(4));
        mkdir($tempDir, 0700, true);

        try {
            $passJsonPath = $tempDir . '/pass.json';
            file_put_contents($passJsonPath, json_encode($this->buildPassData($ticket), JSON_PRETTY_PRINT));
            copy($apple['icon_path'], $tempDir . '/icon.png');

            $manifest = [
                'pass.json' => sha1_file($passJsonPath),
                'icon.png' => sha1_file($tempDir . '/icon.png'),
            ];
            $manifestPath = $tempDir . '/manifest.json';
            file_put_contents($manifestPath, json_encode($manifest));

            // Detached PKCS#7 signature over manifest.json, chained to
            // the WWDR intermediate — the format Apple verifies.
            $signaturePath = $tempDir . '/signature';
            $signed = openssl_pkcs7_sign(
                $manifestPath,
                $signaturePath,
                'file://' . $apple['certificate_path'],
                ['file://' . $apple['private_key_path'], $apple['private_key_passphrase'] ?? ''],
                [],
                PKCS7_BINARY | PKCS7_DETACHED,
                $apple['wwdr_certificate_path'],
            );
            if (! $signed) {
                return response()->json([
                    'message' => 'Wallet pass signing failed.',
                    'reason' => 'wallet_signing_failed',
                ], 502);
            }
            // openssl writes S/MIME; Apple wants the raw DER signature.
            $smime = file_get_contents($signaturePath);
            if (preg_match('/Content-Disposition: attachment; filename="smime\.p7s"\s*\R\R(.+?)\R--/s', $smime, $m)) {
                file_put_contents($signaturePath, base64_decode(preg_replace('/\s+/', '', $m[1])));
            }

            $zipPath = $tempDir . '/pass.pkpass';
            $zip = new \ZipArchive();
            if ($zip->open($zipPath, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
                return response()->json([
                    'message' => 'Wallet pass packaging failed.',
                    'reason' => 'wallet_signing_failed',
                ], 502);
            }
            foreach (['pass.json', 'icon.png', 'manifest.json', 'signature'] as $name) {
                $zip->addFile($tempDir . '/' . $name, $name);
            }
            $zip->close();

            return response()->download($zipPath, "ticket-{$ticket->ticket_id}.pkpass", [
                'Content-Type' => 'application/vnd.apple.pkpass',
            ])->deleteFileAfterSend(true);
        } finally {
            foreach (['pass.json', 'icon.png', 'manifest.json', 'signature'] as $name) {
                @unlink($tempDir . '/' . $name);
            }
            // pass.pkpass is removed by deleteFileAfterSend; the dir
            // itself may briefly remain and is cleaned by the OS.
            @rmdir($tempDir);
        }
    }

    /**
     * Build the pass.json data structure for Apple Wallet.
     */
    private function buildPassData(Ticket $ticket): array
    {
        $event = $ticket->event;
        $tier = $ticket->ticketTier;
        $user = $ticket->user;

        $eventDate = $event->start_datetime ? \Carbon\Carbon::parse($event->start_datetime) : null;
        $relevantDate = $eventDate ? $eventDate->format('Y-m-d\TH:i:s') : now()->addDays(30)->format('Y-m-d\TH:i:s');

        return [
            'formatVersion' => 1,
            'passTypeIdentifier' => config('wallet.apple.pass_type_identifier'),
            'serialNumber' => $ticket->ticket_id ?? $ticket->id,
            'teamIdentifier' => config('wallet.apple.team_identifier'),
            'organizationName' => config('app.name', 'Eventiq'),
            'description' => "Ticket for {$event->title}",
            'logoText' => $event->title,
            'foregroundColor' => 'rgb(255, 255, 255)',
            'backgroundColor' => 'rgb(79, 70, 229)', // indigo-600
            'labelColor' => 'rgb(255, 255, 255)',
            'eventTicket' => [
                'primaryFields' => [
                    [
                        'key' => 'event',
                        'label' => 'EVENT',
                        'value' => $event->title,
                    ],
                ],
                'secondaryFields' => [
                    [
                        'key' => 'date',
                        'label' => 'DATE',
                        'value' => $eventDate ? $eventDate->format('M j, Y g:i A') : 'TBD',
                    ],
                    [
                        'key' => 'venue',
                        'label' => 'VENUE',
                        'value' => $event->venue_name ?? 'TBD',
                    ],
                ],
                'auxiliaryFields' => [
                    [
                        'key' => 'section',
                        'label' => 'TICKET TYPE',
                        'value' => $tier->name ?? 'General Admission',
                    ],
                    [
                        'key' => 'seat',
                        'label' => 'TICKET ID',
                        'value' => $ticket->ticket_id ?? $ticket->id,
                    ],
                ],
                'backFields' => [
                    [
                        'key' => 'terms',
                        'label' => 'TERMS',
                        'value' => 'Valid for one admission. Present this ticket at entry. Non-transferable.',
                    ],
                    [
                        'key' => 'support',
                        'label' => 'SUPPORT',
                        'value' => 'support@eventiq.test',
                    ],
                ],
            ],
            'barcode' => [
                // Owner-gated payload only (valid, not checked-in,
                // not fraud-held); never the raw column.
                'message' => $ticket->qrPayloadForOwner() ?? (string) $ticket->id,
                'format' => 'PKBarcodeFormatQR',
                'messageEncoding' => 'iso-8859-1',
                'altText' => $ticket->ticket_id ?? $ticket->id,
            ],
            'relevantDate' => $relevantDate,
            'locations' => $event->venue_latitude && $event->venue_longitude ? [[
                'latitude' => (float) $event->venue_latitude,
                'longitude' => (float) $event->venue_longitude,
                'relevantText' => "Event at {$event->venue_name}",
            ]] : [],
            'webServiceURL' => config('app.url') . '/api/tickets/' . $ticket->id . '/wallet-pass',
            'authenticationToken' => hash('sha256', $ticket->id . config('app.key')),
        ];
    }

    /** Resolve a ticket by UUID id or by human reference code (ticket_id). */
    private function resolveTicket(string $identifier): ?Ticket
    {
        // Only query the UUID primary key with a UUID: on Postgres a
        // TCK- code compared against a uuid column is a 500, not a miss.
        return Ticket::resolveByCode(
            $identifier,
            ['event', 'ticketTier', 'user', 'fraudEvents', 'refundRequests', 'order.fraudEvents']
        );
    }

    private function authorizeTicketAccess(Ticket $ticket, $user): void
    {
        if (! $user || ($ticket->user_id !== $user->id && ! $user->hasRole('admin'))) {
            abort(403, 'You do not have access to this ticket.');
        }
    }

    /**
     * Shape a ticket for the frontend (superset serving detail/status/delivery).
     */
    private function toTicketArray(Ticket $ticket, $deliveries = null, $policy = null): array
    {
        $user = $ticket->user;
        $event = $ticket->event;
        $tier = $ticket->ticketTier;

        $deliveries ??= DeliveryEvent::where('ticket_id', $ticket->id)
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->limit(50)
            ->get();
        $eligibility = $ticket->refundEligibility($policy, $policy !== null || func_num_args() >= 3);

        $deliveryStatus = [];
        foreach (['email', 'sms', 'dashboard'] as $channel) {
            $last = $deliveries->firstWhere('channel', $channel);
            $deliveryStatus[$channel] = [
                'sent' => $last && in_array($last->status, ['sent', 'delivered', 'opened'], true),
                'status' => $last?->status,
                'recipient' => $last?->recipient,
                'timestamp' => $last ? $last->created_at->toDateTimeString() : null,
            ];
        }

        $code = $ticket->ticket_id ?? null;
        $createdAt = $ticket->created_at ? $ticket->created_at->toDateTimeString() : null;

        return [
            'id' => $ticket->id,
            'code' => $code ?? str_replace('-', '', $ticket->id),
            'ticket_id' => $ticket->ticket_id,
            'status' => $ticket->status,
            'created_at' => $createdAt,
            'createdAt' => $createdAt,
            'type' => $tier->name ?? $ticket->tier ?? null,
            'tier' => $tier->name ?? $ticket->tier ?? null,
            'ticket_tier' => $tier ? $tier->name : null,
            'eventName' => $event->title ?? null,
            'event_name' => $event->title ?? null,
            'eventDate' => $event->start_datetime ?? null,
            'venue' => $event->venue_name ?? null,
            'venue_name' => $event->venue_name ?? null,
            'holderName' => $ticket->attendee_name ?? optional($user)->name ?? null,
            'holder_name' => $ticket->attendee_name ?? optional($user)->name ?? null,
            'attendee_name' => $ticket->attendee_name,
            'attendee_email' => $ticket->attendee_email,
            // QR withheld server-side while fraud-held (same rule as
            // DeliveryController::status) — the payload must not leak
            // through the ticket detail shape either.
            'qr_code_data' => $ticket->qrPayloadForOwner(),
            'qr_code' => $ticket->qrPayloadForOwner(),
            'qr_code_scanned_count' => (int) $ticket->qr_code_scanned_count,
            'checked_in' => (bool) $ticket->checked_in,
            'checked_in_at' => $ticket->checked_in_at,
            'display_status' => $ticket->displayStatus(),
            'fraud_held' => $ticket->fraudHeld(),
            'refund_status' => $eligibility['refund_status'],
            'refund_request_id' => $eligibility['refund_request_id'],
            'refund_eligible' => $eligibility['eligible'],
            'refund_eligibility' => $eligibility,
            // Removed: was a generic nonexistent URL identical for
            // every ticket. qr_code_data is the canonical payload.
            'qr_verify_url' => null,
            'qr_verification_url' => null,
            'order_id' => $ticket->order_id,
            'deliveryStatus' => $deliveryStatus,
            'event' => $event ? [
                'id' => $event->id,
                'title' => $event->title,
                'start_datetime' => $event->start_datetime,
                'venue_name' => $event->venue_name,
                'venue_address' => $event->venue_address,
            ] : null,
            'events' => $deliveries->map(fn (DeliveryEvent $d) => [
                'id' => $d->id,
                'channel' => $d->channel,
                'status' => $d->status,
                'recipient' => $d->recipient,
                'error_message' => $d->error_message,
                'attempt_count' => $d->attempt_count,
                'created_at' => $d->created_at ? $d->created_at->toDateTimeString() : null,
            ])->values(),
        ];
    }
}

