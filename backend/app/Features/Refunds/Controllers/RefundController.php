<?php

namespace App\Features\Refunds\Controllers;

use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Support\Facades\Log;
use App\Features\Refunds\Requests\StoreRefundAppealRequest;
use App\Features\Refunds\Requests\StoreRefundRequest;
use App\Features\Refunds\Resources\RefundRequestResource;
use App\Features\Refunds\Services\RefundService;
use App\Http\Controllers\Controller;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Mail;
use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Services\GuestRefundTokenService;

class RefundController extends Controller
{
    public function __construct(private RefundService $refundService)
    {
    }

    /** POST /api/refunds/request */
    public function requestRefund(StoreRefundRequest $request): JsonResponse
    {
        // Idempotency key: header wins, body field is the fallback.
        $idempotencyKey = $request->header('X-Idempotency-Key')
            ?? $request->validated('idempotency_key');

        try {
            $refundRequest = $this->refundService->requestRefund(
                $request->user()->id,
                $request->validated('ticket_id'),
                $request->validated('reason'),
                $request->validated('refund_method'),
                $request->validated('explanation'),
                $idempotencyKey,
                $this->resolveGuestEmail($request, $request->validated('ticket_id'), consume: true)
            );
        } catch (ModelNotFoundException $e) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        } catch (\RuntimeException $e) {
            return $this->runtimeError($e);
        }

        return (new RefundRequestResource($refundRequest->loadMissing(['ticket.event', 'appeals'])))
            ->response()
            ->setStatusCode(201);
    }

    /**
     * GET /api/refunds/status/{id} — id may be the refund request id,
     * its reference number, or a ticket id (bare deep link resolves to
     * the ticket's latest refund). Owner or guest-email match only;
     * non-owner is 404, never 403.
     */
    public function getStatus(string $id)
    {
        try {
            $refundRequest = $this->refundService->resolveStatus(
                $id, request()->user()->id, $this->resolveGuestEmail(request(), $this->ticketIdForStatus($id)));
        } catch (ModelNotFoundException) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        }

        return new RefundRequestResource($refundRequest);
    }

    /** GET /api/refunds/by-ticket/{ticketId} — latest refund for a ticket. */
    public function latestByTicket(string $ticketId)
    {
        return $this->getStatus($ticketId);
    }

    /**
     * GET /api/refunds/eligibility/{ticketId}?guest_email=
     * Prefetch payload for the request page: owner gets 200 with
     * eligible/reasons; non-owner/unknown ticket is 404.
     */
    public function eligibility(string $ticketId)
    {
        if (! \Illuminate\Support\Str::isUuid($ticketId)) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }
        try {
            $payload = $this->refundService->eligibility(
                request()->user()->id, $ticketId, $this->resolveGuestEmail(request(), $ticketId));
        } catch (ModelNotFoundException) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        return response()->json(['data' => $payload]);
    }

    /** POST /api/refunds/{id}/appeal */
    public function appeal(string $id, StoreRefundAppealRequest $request)
    {
        if (! \Illuminate\Support\Str::isUuid($id)) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        }

        try {
            $refundRequest = $this->refundService->appeal(
                $id,
                $request->user()->id,
                $request->validated('reason'),
                $this->resolveGuestEmail($request, (string) (RefundRequest::find($id)?->ticket_id ?? ''))
            );
        } catch (ModelNotFoundException $e) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        } catch (\RuntimeException $e) {
            return $this->runtimeError($e);
        }

        return new RefundRequestResource($refundRequest->loadMissing(['ticket.event', 'appeals']));
    }

    /**
     * POST /api/refunds/guest-token {ticket_id, email}
     * Always generic 202 (no enumeration). On match, emails a signed
     * expiring token link to the ticket attendee address only.
     */
    public function requestGuestToken(Request $request): JsonResponse
    {
        $data = $request->validate(['ticket_id' => ['required','uuid'], 'email' => ['required','email','max:255']]);
        $ticket = Ticket::with('order')->find($data['ticket_id']);
        $ticketEmail = $ticket?->attendee_email ?? $ticket?->order?->billing_email;
        if ($ticket && $ticket->user_id === null && $ticketEmail && strcasecmp($ticketEmail, $data['email']) === 0) {
            $token = app(GuestRefundTokenService::class)->issue($ticket->id, $ticketEmail, (int) config('refunds.guest_token_ttl_minutes', 60));
            // #64: token in the fragment (never sent to servers, not in
            // access logs/Referer); the SPA reads + strips it on load.
            $link = rtrim((string) config('app.frontend_url'), '/') . '/my-tickets/' . $ticket->id . '/refund-request#guest_token=' . urlencode($token);
            Mail::raw("Use this link within " . config('refunds.guest_token_ttl_minutes', 60) . " minutes to request or check your refund:\n\n{$link}\n\nIf you did not request this, ignore this email.", fn ($m) => $m->to($ticketEmail)->subject('Your EventIQ refund link'));
        }
        return response()->json(['message' => 'If that ticket and email match, a refund link has been emailed.'], 202);
    }

    /**
     * Guest credential resolution: signed token (header X-Guest-Refund-Token
     * or body guest_token only — never query string, #64) scoped to the
     * ticket, or legacy guest_email
     * only when explicitly re-enabled by config (default off).
     */
    private function resolveGuestEmail(Request $request, string $ticketId, bool $consume = false): ?string
    {
        // post() excludes the query string (input() would re-admit it).
        $token = $request->header('X-Guest-Refund-Token') ?? $request->post('guest_token');
        if ($token && $ticketId) {
            $row = app(GuestRefundTokenService::class)->verify((string) $token, $ticketId, $consume);
            if ($row) {
                $ticket = Ticket::with('order')->find($ticketId);
                return $ticket?->attendee_email ?? $ticket?->order?->billing_email;
            }
            return '__invalid_guest_token__';
        }
        if (config('refunds.allow_guest_email_credential')) {
            return $request->input('guest_email') ?? $request->query('guest_email');
        }
        return null;
    }

    private function ticketIdForStatus(string $id): string
    {
        if (\Illuminate\Support\Str::isUuid($id)) {
            return (string) (RefundRequest::find($id)?->ticket_id ?? $id);
        }
        return (string) (RefundRequest::where('reference_number', $id)->value('ticket_id') ?? '');
    }

    private function runtimeError(\RuntimeException $e): JsonResponse
    {
        $code = $e->getCode() >= 400 && $e->getCode() < 600 ? $e->getCode() : 422;
        // Detail goes to the log, never the response: exception
        // text can carry internal state (amounts, statuses, ids).
        Log::warning('refund request failed', ['error' => $e->getMessage(), 'code' => $code]);

        return response()->json(['message' => 'The refund request could not be completed.'], $code);
    }
}
