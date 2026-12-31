<?php

namespace App\Features\Refunds\Services;

use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\Refunds\Enums\RefundAppealStatusEnum;
use App\Features\Refunds\Enums\RefundMethodEnum;
use App\Features\Refunds\Enums\RefundStatusEnum;
use App\Features\Refunds\Jobs\ProcessRefundJob;
use App\Features\Refunds\Models\RefundAppeal;
use App\Features\Refunds\Models\RefundPolicy;
use App\Features\Refunds\Resources\RefundPolicyResource;
use App\Features\Refunds\Models\RefundRequest;
use App\Mail\RefundRequested;
use App\Mail\RefundRequestedOrganizer;
use App\Mail\RefundStatusUpdated;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;

class RefundService
{
    public function __construct(
        private AuditLogService $auditLogService
    ) {
    }

    /**
     * Request a refund for a ticket.
     *
     * Guest tickets (tickets.user_id null) are verified against the
     * attendee/order email; the authenticated caller still needs an
     * account (route is behind bearer auth) but the refund row itself
     * is stored with user_id = null and guest_email set.
     *
     * Idempotency: replaying the same key returns the original request.
     * The key is accepted via the X-Idempotency-Key header or the
     * idempotency_key body field (header wins).
     */
    public function requestRefund(
        string $userId,
        string $ticketId,
        string $reason,
        string $refundMethod = RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value,
        ?string $explanation = null,
        ?string $idempotencyKey = null,
        ?string $guestEmail = null
    ): RefundRequest {
        // Fast-path idempotent replay (also re-checked under lock
        // below). Replay is scoped to the same owner + ticket: a
        // key belonging to someone else is a generic 409, never
        // their refund request (keys are globally unique in DB).
        if ($idempotencyKey) {
            $existing = RefundRequest::where('idempotency_key', $idempotencyKey)->first();
            if ($existing) {
                return $this->scopedReplay($existing, $userId, $ticketId, $guestEmail);
            }
        }

        $ticket = Ticket::with(['order.items', 'ticketTier', 'event.organizer.user'])->findOrFail($ticketId);
        $isGuestTicket = $ticket->user_id === null;

        if (!$isGuestTicket && (string) $ticket->user_id !== $userId) {
            throw new \RuntimeException('This ticket does not belong to you.', 403);
        }

        if ($isGuestTicket) {
            $ticketEmail = $ticket->attendee_email ?? $ticket->order?->billing_email;
            if (!$guestEmail || !$ticketEmail || strcasecmp($ticketEmail, $guestEmail) !== 0) {
                throw new \RuntimeException('Guest ticket email mismatch.', 403);
            }
        }

        // Only original-payment-method refunds are implemented.
        // Store credit / alternative methods must be rejected here,
        // before any auto-approval: previously they were accepted
        // and then executed as a gateway refund to the original
        // card, which is not what the customer chose.
        if ($refundMethod !== RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value) {
            throw new \RuntimeException(
                'Refund method "' . $refundMethod . '" is not supported. '
                . 'Only refunds to the original payment method are available.',
                422
            );
        }

        if ($ticket->status !== 'valid') {
            throw new \RuntimeException('This ticket is not eligible for refund. Current status: ' . $ticket->status, 403);
        }

        $fraudEvent = FraudEvent::where(function ($q) use ($ticketId, $ticket) {
            $q->where('ticket_id', $ticketId)->orWhere('order_id', $ticket->order_id);
        })->whereIn('status', FraudEvent::BLOCKING_STATUSES)
            ->where('created_at', '>', now()->subDays(30))
            ->first();

        if ($fraudEvent) {
            throw new \RuntimeException('This ticket is not eligible for refund due to a fraud investigation.', 403);
        }

        $event = $ticket->event;
        $policy = RefundPolicy::where('event_id', $event->id)->where('is_active', true)
            ->latest('created_at')->first();

        $this->enforcePolicy($policy, $ticket, $reason, $refundMethod, $isGuestTicket ? null : $userId, $guestEmail);

        try {
            // Autocommit, no DB::transaction + lockForUpdate (aborts
            // SQLSTATE 25P02 on the Neon pooler). Race arbiters are
            // the partial unique index on active refund per ticket
            // and the unique idempotency key: a concurrent duplicate
            // loses at INSERT and is mapped to 409/replay in the
            // catch below, never a second refund. Side effects
            // (job dispatch, inbox, mail) run after the row exists
            // and are individually best-effort/idempotent.
            \App\Support\AbortedConnectionGuard::clear('refund.request', $userId);
            if ($idempotencyKey) {
                $existingIdempotent = RefundRequest::where('idempotency_key', $idempotencyKey)
                    ->first();
                if ($existingIdempotent) {
                    return $this->scopedReplay($existingIdempotent, $userId, $ticketId, $guestEmail);
                }
            }

            $existing = RefundRequest::where('ticket_id', $ticketId)
                ->whereIn('status', RefundStatusEnum::activeValues())
                ->first();
            if ($existing) {
                throw new \RuntimeException('A refund request for this ticket is already in progress.', 409);
            }

            // Original-payment-method refunds go back through the
            // gateway transaction that funded the order — a saved
            // payment method on the buyer's account is NOT required
            // (most buyers never save one; requiring it blocked
            // every ordinary refund). orders.gateway_transaction_id
            // is never written by checkout/webhook fulfilment, so
            // resolve the funding payment instead: the captured
            // payment row carries the gateway + transaction id
            // (payment_intent_id is the Paystack reference fallback,
            // mirroring PaymentGatewayService::processRefund).
            $payment = null;
            if ($refundMethod === RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value && $ticket->order) {
                $payment = $this->fundingPayment($ticket);
                $gateway = $payment?->gateway?->value ?? (string) ($payment?->gateway ?? $ticket->order->payment_gateway ?? '');
                $gatewayTransactionId = $payment?->gateway_transaction_id
                    ?? $payment?->payment_intent_id
                    ?? $ticket->order->gateway_transaction_id
                    ?? $ticket->order->payment_intent_id;
                // Legacy orders with no payment rows at all can
                // still refund via the order's own gateway
                // identifiers (processRefund supports that);
                // payment rows that exist but never captured
                // mean the money never landed — reject.
                $legacyOrderOnly = !$payment
                    && !\App\Features\Checkout\Models\Payment::where('order_id', $ticket->order_id)->exists();
                if ((!$payment && !$legacyOrderOnly) || $gateway === '' || !$gatewayTransactionId) {
                    throw new \RuntimeException('Cannot process refund to original payment: no gateway transaction found.', 422);
                }
            }

            $originalAmount = $this->amountPaidForTicket($ticket);
            $refundPercentage = $policy ? (float) $policy->refund_percentage_before_event : 100.00;
            if ($event->start_datetime->isPast() && $policy && $policy->refund_percentage_after_event_start !== null) {
                $refundPercentage = (float) $policy->refund_percentage_after_event_start;
            }
            $refundAmount = round($originalAmount * ($refundPercentage / 100), 2);

            $requiresApproval = $policy ? (bool) $policy->requires_approval : true;
            $autoApproveThreshold = $policy?->auto_approve_threshold;
            // Guest tickets are verified by email only — anyone
            // who knows/guesses the attendee email could trigger
            // an auto-approved refund. Guests ALWAYS require
            // admin approval, whatever the policy says.
            // (Follow-up, not done here: a signed token sent to
            // the guest email would prove mailbox control and
            // could restore auto-approval for guests.)
            $status = (!$isGuestTicket
                && (!$requiresApproval || ($autoApproveThreshold !== null && $refundAmount <= (float) $autoApproveThreshold)))
                ? RefundStatusEnum::APPROVED : RefundStatusEnum::PENDING;

            $refundRequest = RefundRequest::create([
                'ticket_id' => $ticketId,
                'order_id' => $ticket->order_id,
                'user_id' => $isGuestTicket ? null : $userId,
                'guest_email' => $isGuestTicket ? $guestEmail : null,
                'event_id' => $event->id,
                'refund_policy_id' => $policy?->id,
                'policy_version_id' => $policy ? (string) $policy->id : null,
                'policy_snapshot' => $policy?->snapshot(),
                'payment_id' => $payment?->id,
                'original_amount' => $originalAmount,
                'refund_amount' => $refundAmount,
                'refund_percentage' => $refundPercentage,
                'requested_amount' => $refundAmount,
                'currency' => $ticket->order?->currency ?? $event->currency ?? 'NGN',
                'reason' => $reason,
                'explanation' => $explanation,
                'refund_method' => $refundMethod,
                'status' => $status,
                'reference_number' => 'REF-' . strtoupper(Str::random(10)),
                'expected_processing_days' => $policy ? $policy->processing_time_business_days : 3,
                'idempotency_key' => $idempotencyKey,
            ]);

            $this->auditLogService->log('refund.requested', 'refund_request', $refundRequest->id, [
                'ticket_id' => $ticketId,
                'original_amount' => $originalAmount,
                'refund_amount' => $refundAmount,
                'refund_percentage' => $refundPercentage,
                'status' => $status->value,
                'refund_method' => $refundMethod,
                'is_guest_ticket' => $isGuestTicket,
                // Guest requests are email-verified only; record
                // the authenticated caller who submitted it so an
                // admin reviewing/approving can see who asked.
                'submitted_by_user_id' => $userId,
            ], $userId);

            if ($status === RefundStatusEnum::APPROVED) {
                // The job claims atomically, so dispatch is safe to
                // repeat; a dispatch failure must not 500 a refund
                // request that already exists (an idempotent replay
                // re-dispatches an approved, unclaimed request).
                try {
                    ProcessRefundJob::dispatch($refundRequest->id);
                } catch (\Throwable $e) {
                    Log::warning('Refund job dispatch failed; replay will re-dispatch', [
                        'refund_request_id' => $refundRequest->id, 'error' => $e->getMessage(),
                    ]);
                }
            }

            try {
                $this->notifyRefundInbox($refundRequest, 'requested');
            } catch (\Throwable $e) {
                Log::warning('Refund inbox notification failed', [
                    'refund_request_id' => $refundRequest->id, 'error' => $e->getMessage(),
                ]);
            }

            $recipientEmail = $ticket->attendee_email ?? $guestEmail ?? $ticket->user?->email;
            if ($recipientEmail && $this->refundEmailAllowed($refundRequest)) {
                try {
                    Mail::to($recipientEmail)->queue(new RefundRequested($refundRequest));
                } catch (\Throwable $e) {
                    Log::warning('Failed to queue refund requested email: ' . $e->getMessage());
                }
            }
            try {
                // Audit #53: profile email is unverified; use the
                // organizer account email as the recipient.
                $organizerEmail = $event->organizer?->user?->email;
                if ($organizerEmail) {
                    Mail::to($organizerEmail)->queue(new RefundRequestedOrganizer($refundRequest));
                }
            } catch (\Throwable $e) {
                Log::warning('Failed to queue organizer refund notification: ' . $e->getMessage());
            }

            return $refundRequest;
        } catch (QueryException $e) {
            // Concurrent duplicate (partial unique index) or idempotency race:
            // surface as a friendly conflict / replay, never a 500.
            if ($idempotencyKey) {
                $existing = RefundRequest::where('idempotency_key', $idempotencyKey)->first();
                if ($existing) {
                    return $this->scopedReplay($existing, $userId, $ticketId, $guestEmail);
                }
            }
            if ($this->isUniqueViolation($e)) {
                throw new \RuntimeException('A refund request for this ticket is already in progress.', 409);
            }
            throw $e;
        }
    }

    /**
     * The captured payment that funded this ticket's order. A
     * partially-refunded payment still funds the remainder; failed /
     * pending / charged-back attempts never captured (or no longer
     * hold) the money and cannot fund a refund.
     */
    private function fundingPayment(Ticket $ticket): ?Payment
    {
        if (!$ticket->order_id) {
            return null;
        }

        return Payment::where('order_id', $ticket->order_id)
            ->whereIn('status', ['success', 'partially_refunded'])
            ->orderByRaw("CASE WHEN status = 'success' THEN 0 ELSE 1 END")
            ->orderByDesc('created_at')
            ->first();
    }

    /**
     * Return the original request only when the replaying caller
     * owns it (same user, or guest-email match) for the same
     * ticket; otherwise a generic conflict with no data leak.
     */
    private function scopedReplay(RefundRequest $existing, string $userId, string $ticketId, ?string $guestEmail): RefundRequest
    {
        $sameTicket = (string) $existing->ticket_id === $ticketId;
        $sameOwner = $existing->user_id !== null
            ? (string) $existing->user_id === $userId
            : ($guestEmail !== null && $existing->guest_email !== null
                && strcasecmp($existing->guest_email, $guestEmail) === 0);
        if ($sameTicket && $sameOwner) {
            // Heal a lost dispatch: an auto-approved request whose
            // job dispatch failed after the row was created would
            // otherwise sit approved forever. The job claims
            // atomically, so re-dispatch cannot double-refund.
            if ($existing->status === RefundStatusEnum::APPROVED) {
                try {
                    ProcessRefundJob::dispatch($existing->id);
                } catch (\Throwable $e) {
                    Log::warning('Refund replay re-dispatch failed', [
                        'refund_request_id' => $existing->id, 'error' => $e->getMessage(),
                    ]);
                }
            }

            return $existing;
        }

        throw new \RuntimeException('This idempotency key has already been used.', 409);
    }

    /**
     * Resolve a refund status lookup for the owner (or guest-email
     * match). $identifier may be the refund request id, its reference
     * number, or a TICKET id (bare deep link /refunds/status/{ticketId}
     * with no refund id) — a ticket id resolves to that ticket's
     * LATEST refund request. Non-owner / unknown always 404s so
     * existence is never leaked.
     */
    public function resolveStatus(string $identifier, string $userId, ?string $guestEmail = null): RefundRequest
    {
        $owned = function ($query) use ($userId, $guestEmail) {
            $query->where(function ($q) use ($userId, $guestEmail) {
                $q->where('user_id', $userId);
                if ($guestEmail) {
                    $q->orWhere('guest_email', $guestEmail);
                }
            });
        };

        $isUuid = Str::isUuid($identifier);
        $refund = RefundRequest::with(['ticket.event', 'appeals'])
            ->where(function ($q) use ($identifier, $isUuid) {
                // uuid columns reject non-uuid comparisons on Postgres.
                if ($isUuid) {
                    $q->where('id', $identifier);
                }
                $q->orWhere('reference_number', $identifier);
            })
            ->tap($owned)
            ->first();
        if ($refund) {
            return $refund;
        }

        if (! $isUuid) {
            throw new \Illuminate\Database\Eloquent\ModelNotFoundException('Refund request not found.');
        }
        // Ticket-id deep link: latest refund for that ticket, owned.
        $refund = RefundRequest::with(['ticket.event', 'appeals'])
            ->where('ticket_id', $identifier)
            ->tap($owned)
            ->latest('created_at')
            ->first();
        if ($refund) {
            return $refund;
        }

        throw new \Illuminate\Database\Eloquent\ModelNotFoundException('Refund request not found.');
    }

    /**
     * Ownership + eligibility prefetch for the refund request page.
     * Non-owner / unknown ticket throws ModelNotFoundException (404,
     * no existence leak); an owner always gets a payload with
     * eligible=false + reasons instead of an error, so prefetching
     * never surfaces a spurious 403.
     *
     * @return array<string,mixed>
     */
    public function eligibility(string $userId, string $ticketId, ?string $guestEmail = null): array
    {
        $ticket = Ticket::with(['order.items', 'ticketTier', 'event.organizer.user'])->find($ticketId);
        if (! $ticket) {
            throw new \Illuminate\Database\Eloquent\ModelNotFoundException('Ticket not found.');
        }
        $isGuestTicket = $ticket->user_id === null;
        if (! $isGuestTicket && (string) $ticket->user_id !== $userId) {
            throw new \Illuminate\Database\Eloquent\ModelNotFoundException('Ticket not found.');
        }
        if ($isGuestTicket) {
            $ticketEmail = $ticket->attendee_email ?? $ticket->order?->billing_email;
            if (! $guestEmail || ! $ticketEmail || strcasecmp($ticketEmail, $guestEmail) !== 0) {
                throw new \Illuminate\Database\Eloquent\ModelNotFoundException('Ticket not found.');
            }
        }

        $reasons = [];
        if ($ticket->status !== 'valid') {
            $reasons[] = 'ticket_not_valid';
        }
        $fraudEvent = FraudEvent::where(function ($q) use ($ticketId, $ticket) {
            $q->where('ticket_id', $ticketId)->orWhere('order_id', $ticket->order_id);
        })->whereIn('status', FraudEvent::BLOCKING_STATUSES)
            ->where('created_at', '>', now()->subDays(30))->exists();
        if ($fraudEvent) {
            $reasons[] = 'fraud_investigation';
        }

        $event = $ticket->event;
        $policy = $event ? RefundPolicy::where('event_id', $event->id)
            ->where('is_active', true)->latest('created_at')->first() : null;

        if ($event && $event->start_datetime?->isPast()
            && (! $policy || ! $policy->allow_refunds_after_event_start)) {
            $reasons[] = 'event_started';
        }
        if ($policy && $policy->refund_window_days !== null && $ticket->order?->created_at) {
            $deadline = $ticket->order->created_at->copy()->addDays((int) $policy->refund_window_days);
            if (now()->greaterThan($deadline)) {
                $reasons[] = 'refund_window_closed';
            }
        }

        $existing = RefundRequest::where('ticket_id', $ticketId)
            ->whereIn('status', RefundStatusEnum::activeValues())
            ->latest('created_at')->first();
        if ($existing) {
            $reasons[] = 'refund_already_in_progress';
        }
        $latest = $existing ?? RefundRequest::where('ticket_id', $ticketId)
            ->latest('created_at')->first();

        $originalAmount = $this->amountPaidForTicket($ticket);
        $percentage = $policy ? (float) $policy->refund_percentage_before_event : 100.00;
        if ($event && $event->start_datetime?->isPast() && $policy
            && $policy->refund_percentage_after_event_start !== null) {
            $percentage = (float) $policy->refund_percentage_after_event_start;
        }

        return [
            'eligible' => $reasons === [],
            'reasons' => $reasons,
            'ticket' => [
                'id' => (string) $ticket->id,
                'status' => $ticket->status,
                'event' => $event ? [
                    'id' => (int) $event->id,
                    'title' => $event->title,
                    'startDatetime' => $event->start_datetime?->toISO8601String(),
                ] : null,
            ],
            'originalAmount' => number_format($originalAmount, 2, '.', ''),
            'refundPercentage' => $percentage,
            'estimatedRefundAmount' => number_format(round($originalAmount * $percentage / 100, 2), 2, '.', ''),
            'currency' => $ticket->order?->currency ?? $event?->currency ?? 'NGN',
            'policy' => $policy ? (new RefundPolicyResource($policy))->resolve() : null,
            // Only implemented methods are offered, even if a legacy
            // policy lists store credit / alternative methods.
            'allowedRefundMethods' => $policy?->allowed_refund_methods
                ? array_values(array_intersect(
                    $policy->allowed_refund_methods,
                    [RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value]
                ))
                : [RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value],
            'allowedReasons' => $policy?->refund_reasons,
            'existingRefund' => $latest ? [
                'refundRequestId' => $latest->id,
                'referenceNumber' => $latest->reference_number,
                'status' => $latest->status?->value,
            ] : null,
        ];
    }

    private function enforcePolicy(?RefundPolicy $policy, Ticket $ticket, string $reason, string $refundMethod, ?string $userId, ?string $guestEmail): void
    {
        $event = $ticket->event;

        if ($event->start_datetime->isPast() && (!$policy || !$policy->allow_refunds_after_event_start)) {
            throw new \RuntimeException('The event has already started and refunds are not allowed after the event begins.', 403);
        }

        if (!$policy) {
            return;
        }

        if ($policy->refund_window_days !== null && $ticket->order?->created_at) {
            $deadline = $ticket->order->created_at->copy()->addDays((int) $policy->refund_window_days);
            if (now()->greaterThan($deadline)) {
                throw new \RuntimeException(
                    "The refund window for this event ({$policy->refund_window_days} days from purchase) has closed.",
                    403
                );
            }
        }

        if (!empty($policy->allowed_refund_methods)
            && !in_array($refundMethod, $policy->allowed_refund_methods, true)) {
            throw new \RuntimeException(
                'Refund method "' . $refundMethod . '" is not allowed for this event. Allowed methods: '
                . implode(', ', $policy->allowed_refund_methods),
                422
            );
        }

        if (!empty($policy->refund_reasons)
            && !in_array($reason, $policy->refund_reasons, true)) {
            throw new \RuntimeException(
                'Refund reason "' . $reason . '" is not allowed for this event. Allowed reasons: '
                . implode(', ', $policy->refund_reasons),
                422
            );
        }

        if ($policy->max_refunds_per_user !== null) {
            $count = RefundRequest::where('event_id', $event->id)
                ->whereIn('status', [...RefundStatusEnum::activeValues(), RefundStatusEnum::COMPLETED->value])
                ->when($userId, fn ($q) => $q->where('user_id', $userId))
                ->when(!$userId && $guestEmail, fn ($q) => $q->where('guest_email', $guestEmail))
                ->count();
            if ($count >= (int) $policy->max_refunds_per_user) {
                throw new \RuntimeException(
                    "You have reached the maximum number of refunds ({$policy->max_refunds_per_user}) for this event.",
                    403
                );
            }
        }
    }

    /**
     * Amount actually paid for this ticket. The order item's unit price
     * is scaled by total/subtotal so discounts, tax and fees are shared
     * proportionally; falls back to tier price, then order total split
     * across its tickets. (Per-ticket paid amount is not stored directly.)
     */
    private function amountPaidForTicket(Ticket $ticket): float
    {
        $order = $ticket->order;
        $item = $order?->items?->firstWhere('ticket_tier_id', $ticket->ticket_tier_id)
            ?? $order?->items?->first();

        if ($item && (float) $item->unit_price > 0) {
            $unit = (float) $item->unit_price;
            $subtotal = (float) ($order->subtotal ?? 0);
            if ($subtotal > 0 && (float) $order->total_amount > 0) {
                $unit = $unit * ((float) $order->total_amount / $subtotal);
            }
            return round($unit, 2);
        }

        if ($ticket->ticketTier && (float) $ticket->ticketTier->price > 0) {
            return round((float) $ticket->ticketTier->price, 2);
        }

        if ($order && (float) $order->total_amount > 0) {
            $ticketCount = max(1, $order->tickets()->count());
            return round((float) $order->total_amount / $ticketCount, 2);
        }

        return 0.0;
    }

    /**
     * Approve a pending refund request, then queue gateway processing.
     * Only pending requests can be approved (appealed requests return to
     * pending). Approved amount must be > 0 and <= the refund amount.
     */
    public function approve(string $refundRequestId, string $adminUserId, ?float $approvedAmount = null, ?string $adminNotes = null): RefundRequest
    {
        // Autocommit conditional claim, no DB::transaction +
        // lockForUpdate (aborts SQLSTATE 25P02 on the Neon pooler,
        // same shape appeal() was converted from). Pre-read guards,
        // then ONE conditional UPDATE pending -> approved is the
        // claim: a concurrent approve/reject makes it affect 0 rows
        // and the loser re-reads for the same 422 the locked
        // version produced. Only the claimer resolves appeals,
        // dispatches processing and audits.
        \App\Support\AbortedConnectionGuard::clear('refund.approve', $adminUserId);
        $refundRequest = RefundRequest::where('id', $refundRequestId)->firstOrFail();

        $this->assertNotOwnRefund($refundRequest, $adminUserId, 'approve');

        if ($refundRequest->status !== RefundStatusEnum::PENDING) {
            throw new \RuntimeException(
                "Only pending refund requests can be approved (current status: {$refundRequest->status->value}).",
                422
            );
        }

        // Legacy rows may carry an unimplemented method; approving
        // one would execute it as a gateway refund. Reject instead.
        $method = $refundRequest->refund_method instanceof \BackedEnum
            ? $refundRequest->refund_method->value
            : (string) ($refundRequest->refund_method ?? '');
        if ($method !== '' && $method !== RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value) {
            throw new \RuntimeException(
                "Refund method '{$method}' is not supported; only original_payment_method refunds can be approved.",
                422
            );
        }

        $amount = $approvedAmount ?? (float) $refundRequest->refund_amount;
        $cap = (float) $refundRequest->refund_amount;
        if ($amount <= 0 || $amount > $cap) {
            throw new \RuntimeException(
                "Approved amount must be greater than 0 and no more than the refund amount ({$cap}).",
                422
            );
        }

        $now = now();
        $claimed = RefundRequest::where('id', $refundRequest->id)
            ->where('status', RefundStatusEnum::PENDING->value)
            ->update([
                'status' => RefundStatusEnum::APPROVED->value,
                'approved_amount' => $amount,
                'admin_notes' => $adminNotes,
                'reviewed_at' => $now,
                'reviewed_by' => $adminUserId,
                'approved_at' => $now,
                'approved_by' => $adminUserId,
                'updated_at' => $now,
            ]);
        if ($claimed !== 1) {
            $fresh = RefundRequest::where('id', $refundRequestId)->firstOrFail();
            throw new \RuntimeException(
                "Only pending refund requests can be approved (current status: {$fresh->status->value}).",
                422
            );
        }
        $refundRequest = $refundRequest->fresh();

        $this->resolvePendingAppeals($refundRequest, RefundAppealStatusEnum::APPROVED, $adminUserId, $adminNotes);

        try {
            ProcessRefundJob::dispatch($refundRequest->id);
        } catch (\Throwable $e) {
            // Dispatch failure must not strand an approved refund
            // with no processing job (retry only accepts failed):
            // compensate back to pending, conditional on our claim
            // still being in place, so the admin can re-approve.
            // A job that did queue despite the error sees pending
            // and drops without claiming.
            \App\Support\AbortedConnectionGuard::clear('refund.approve_compensate', $adminUserId);
            RefundRequest::where('id', $refundRequest->id)
                ->where('status', RefundStatusEnum::APPROVED->value)
                ->where('approved_by', $adminUserId)
                ->where('approved_at', $now)
                ->update([
                    'status' => RefundStatusEnum::PENDING->value,
                    'approved_amount' => null,
                    'approved_at' => null,
                    'approved_by' => null,
                    'updated_at' => now(),
                ]);
            throw new \RuntimeException('Refund approval could not queue processing; please retry.', 503, $e);
        }

        // Audit/notify/email are best-effort after the claim and
        // dispatch landed: a failure there must not 500 an
        // approval that already queued money movement.
        try {
            $this->auditLogService->log('refund.approved', 'refund_request', $refundRequest->id, [
                'previous_status' => RefundStatusEnum::PENDING->value,
                'status' => RefundStatusEnum::APPROVED->value,
                'approved_amount' => $refundRequest->approved_amount,
                'processing_queued' => true,
            ], $adminUserId);
            $this->notifyRefundInbox($refundRequest, 'approved');
        } catch (\Throwable $e) {
            Log::warning('Refund approval audit/notify failed', [
                'refund_request_id' => $refundRequest->id, 'error' => $e->getMessage(),
            ]);
        }
        $this->sendStatusEmail($refundRequest);

        return $refundRequest->fresh();
    }

    public function reject(string $refundRequestId, string $adminUserId, string $adminNotes): RefundRequest
    {
        // Autocommit conditional claim (see approve()).
        \App\Support\AbortedConnectionGuard::clear('refund.reject', $adminUserId);
        $refundRequest = RefundRequest::where('id', $refundRequestId)->firstOrFail();

        $this->assertNotOwnRefund($refundRequest, $adminUserId, 'reject');

        if ($refundRequest->status !== RefundStatusEnum::PENDING) {
            throw new \RuntimeException(
                "Only pending refund requests can be rejected (current status: {$refundRequest->status->value}).",
                422
            );
        }

        $now = now();
        $claimed = RefundRequest::where('id', $refundRequest->id)
            ->where('status', RefundStatusEnum::PENDING->value)
            ->update([
                'status' => RefundStatusEnum::REJECTED->value,
                'rejection_reason' => $adminNotes,
                'admin_notes' => $adminNotes,
                'reviewed_at' => $now,
                'reviewed_by' => $adminUserId,
                'updated_at' => $now,
            ]);
        if ($claimed !== 1) {
            $fresh = RefundRequest::where('id', $refundRequestId)->firstOrFail();
            throw new \RuntimeException(
                "Only pending refund requests can be rejected (current status: {$fresh->status->value}).",
                422
            );
        }
        $refundRequest = $refundRequest->fresh();

        $this->resolvePendingAppeals($refundRequest, RefundAppealStatusEnum::REJECTED, $adminUserId, $adminNotes);

        try {
            $this->auditLogService->log('refund.rejected', 'refund_request', $refundRequest->id, [
                'previous_status' => RefundStatusEnum::PENDING->value,
                'status' => RefundStatusEnum::REJECTED->value,
            ], $adminUserId);
            $this->notifyRefundInbox($refundRequest, 'rejected');
        } catch (\Throwable $e) {
            Log::warning('Refund rejection audit/notify failed', [
                'refund_request_id' => $refundRequest->id, 'error' => $e->getMessage(),
            ]);
        }
        $this->sendStatusEmail($refundRequest);

        return $refundRequest->fresh();
    }

    private function resolvePendingAppeals(RefundRequest $refundRequest, RefundAppealStatusEnum $status, string $adminUserId, ?string $notes): void
    {
        if (!\Illuminate\Support\Facades\Schema::hasTable('refund_appeals')) {
            return;
        }
        $refundRequest->appeals()
            ->where('status', RefundAppealStatusEnum::PENDING->value)
            ->update([
                'status' => $status->value,
                'reviewed_by' => $adminUserId,
                'review_notes' => $notes,
                'reviewed_at' => now(),
            ]);
    }

    /**
     * Appeal a rejected refund request. Creates a real RefundAppeal row
     * and returns the request to pending for re-review. Limited to
     * config('refunds.max_appeals') appeals within
     * config('refunds.appeal_deadline_days') days of the rejection.
     * Guest requests are matched by guest_email instead of user_id.
     */
    public function appeal(string $refundRequestId, string $userId, string $appealReason, ?string $guestEmail = null): RefundRequest
    {
        // Autocommit conditional claim, no DB::transaction +
        // lockForUpdate (aborts SQLSTATE 25P02 on the Neon pooler).
        // The claim UPDATE only lands from rejected at the observed
        // appeal_count below the cap, so concurrent appeals cannot
        // both count or exceed max_appeals; only the claimer
        // creates the RefundAppeal row, and a failure there
        // compensates the claim back to rejected.
        \App\Support\AbortedConnectionGuard::clear('refund.appeal', $userId);
        $refundRequest = RefundRequest::where('id', $refundRequestId)->firstOrFail();

        $isOwner = $refundRequest->user_id !== null
            ? (string) $refundRequest->user_id === $userId
            : ($guestEmail !== null && $refundRequest->guest_email !== null
                && strcasecmp($refundRequest->guest_email, $guestEmail) === 0);
        if (! $isOwner) {
            throw new \RuntimeException('This refund request does not belong to you.', 403);
        }

        if ($refundRequest->status !== RefundStatusEnum::REJECTED) {
            throw new \RuntimeException('Only rejected refund requests can be appealed.', 422);
        }

        $maxAppeals = (int) config('refunds.max_appeals', 3);
        if ($refundRequest->appeal_count >= $maxAppeals) {
            throw new \RuntimeException("Maximum number of appeals ({$maxAppeals}) reached.", 422);
        }

        $deadline = $refundRequest->appealDeadline();
        if ($deadline && now()->greaterThan($deadline)) {
            throw new \RuntimeException(
                'The appeal deadline (' . config('refunds.appeal_deadline_days', 14)
                . ' days from rejection) has passed.',
                422
            );
        }

        $claimedCount = (int) $refundRequest->appeal_count + 1;
        $claimed = RefundRequest::where('id', $refundRequest->id)
            ->where('status', RefundStatusEnum::REJECTED->value)
            ->where('appeal_count', $refundRequest->appeal_count)
            ->where('appeal_count', '<', $maxAppeals)
            ->update([
                'status' => RefundStatusEnum::PENDING->value,
                'appeal_count' => $claimedCount,
                'last_appeal_at' => now(),
                'updated_at' => now(),
            ]);
        if ($claimed !== 1) {
            $fresh = RefundRequest::where('id', $refundRequestId)->firstOrFail();
            if ($fresh->appeal_count >= $maxAppeals) {
                throw new \RuntimeException("Maximum number of appeals ({$maxAppeals}) reached.", 422);
            }
            throw new \RuntimeException('Only rejected refund requests can be appealed.', 422);
        }

        try {
            RefundAppeal::create([
                'refund_request_id' => $refundRequest->id,
                'user_id' => $refundRequest->user_id,
                'appeal_reason' => $appealReason,
                'status' => RefundAppealStatusEnum::PENDING,
            ]);
        } catch (\Throwable $e) {
            // Compensate: restore rejected + prior count so the
            // appeal can be retried instead of stranding a pending
            // request with no appeal row.
            \App\Support\AbortedConnectionGuard::clear('refund.appeal_compensate', $userId);
            RefundRequest::where('id', $refundRequest->id)
                ->where('status', RefundStatusEnum::PENDING->value)
                ->where('appeal_count', $claimedCount)
                ->update([
                    'status' => RefundStatusEnum::REJECTED->value,
                    'appeal_count' => $claimedCount - 1,
                    'updated_at' => now(),
                ]);
            throw $e;
        }

        // AuditLogService is best-effort internally; never let it
        // 500 an appeal that already landed.
        try {
            $this->auditLogService->log('refund.appealed', 'refund_request', $refundRequest->id, [
                'appeal_count' => $claimedCount,
                'appeal_reason' => $appealReason,
            ], $refundRequest->user_id);
        } catch (\Throwable $e) {
            Log::warning('Refund appeal audit failed', [
                'refund_request_id' => $refundRequest->id, 'error' => $e->getMessage(),
            ]);
        }

        return $refundRequest->fresh();
    }

    /**
     * Re-queue a failed refund for gateway processing (admin retry).
     * The job claims failed -> processing atomically; attempts are capped.
     */
    public function retryProcessing(string $refundRequestId, string $adminUserId): RefundRequest
    {
        $refundRequest = RefundRequest::findOrFail($refundRequestId);

        $this->assertNotOwnRefund($refundRequest, $adminUserId, 'retry');

        if ($refundRequest->status !== RefundStatusEnum::FAILED) {
            throw new \RuntimeException(
                "Only failed refund requests can be retried (current status: {$refundRequest->status->value}).",
                422
            );
        }
        if ($refundRequest->processing_attempts >= (int) config('refunds.max_processing_attempts', 3)) {
            throw new \RuntimeException('Maximum processing attempts reached for this refund.', 422);
        }
        $method = $refundRequest->refund_method instanceof \BackedEnum
            ? $refundRequest->refund_method->value
            : (string) ($refundRequest->refund_method ?? '');
        if ($method !== '' && $method !== RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value) {
            throw new \RuntimeException(
                "Refund method '{$method}' is not supported; only original_payment_method refunds can be processed.",
                422
            );
        }

        ProcessRefundJob::dispatch($refundRequest->id);

        $this->auditLogService->log('refund.retry_requested', 'refund_request', $refundRequest->id, [
            'processing_attempts' => $refundRequest->processing_attempts,
        ], $adminUserId);

        return $refundRequest;
    }

    /**
     * Maker-checker (#65): requester never approves/rejects/retries
     * their own refund — including guest refunds (user_id=null)
     * bought under the admin's own email.
     */
    private function assertNotOwnRefund(RefundRequest $refundRequest, string $adminUserId, string $verb): void
    {
        $own = $refundRequest->user_id !== null
            && (string) $refundRequest->user_id === (string) $adminUserId;
        if (! $own && $refundRequest->guest_email !== null) {
            $actorEmail = \App\Models\User::whereKey($adminUserId)->value('email');
            $own = $actorEmail !== null
                && strcasecmp(trim($refundRequest->guest_email), trim($actorEmail)) === 0;
        }
        if ($own) {
            throw new \RuntimeException(
                "Cannot {$verb} your own refund request — a second admin must review it.",
                403
            );
        }
    }

    private function isUniqueViolation(QueryException $e): bool
    {
        return in_array((string) $e->getCode(), ['23000', '23505'], true)
            || str_contains($e->getMessage(), 'UNIQUE constraint')
            || str_contains($e->getMessage(), 'Duplicate entry');
    }

    private function sendStatusEmail(RefundRequest $refundRequest): void
    {
        try {
            $ticket = $refundRequest->ticket;
            $email = $ticket?->attendee_email ?? $refundRequest->guest_email ?? $refundRequest->user?->email;
            if ($email && $this->refundEmailAllowed($refundRequest)) {
                Mail::to($email)->queue(new RefundStatusUpdated($refundRequest));
            }
        } catch (\Throwable $e) {
            Log::warning('Failed to queue refund status email: ' . $e->getMessage());
        }
    }

    /** Attendee refund emails respect email_ticket_updates (guests: always). */
    private function refundEmailAllowed(RefundRequest $refundRequest): bool
    {
        if (! $refundRequest->user_id) {
            return true;
        }

        return app(\App\Features\Notifications\Services\InboxNotificationService::class)
            ->emailAllowed((string) $refundRequest->user_id, 'ticket_updates');
    }

    private function notifyRefundInbox(RefundRequest $refundRequest, string $outcome): void
    {
        if (! $refundRequest->user_id) {
            return; // guest refund: email only, no account inbox
        }
        $titles = [
            'requested' => 'Refund requested',
            'approved' => 'Refund approved',
            'rejected' => 'Refund update',
        ];
        app(\App\Features\Notifications\Services\InboxNotificationService::class)->notify(
            (string) $refundRequest->user_id,
            'refund_status',
            $titles[$outcome] ?? 'Refund update',
            'Your refund request is ' . $outcome . '.',
            [
                'refund_request_id' => $refundRequest->id,
                'status' => $refundRequest->status instanceof \BackedEnum
                    ? $refundRequest->status->value : (string) $refundRequest->status,
                'url' => '/my-tickets',
            ],
            dedupeKey: 'refund:' . $refundRequest->id . ':' . $outcome,
            category: 'ticket_updates',
        );
    }
}
