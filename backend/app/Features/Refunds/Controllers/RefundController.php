<?php

namespace App\Features\Refunds\Controllers;

use App\Features\Refunds\Models\RefundRequest;
use App\Features\Refunds\Requests\StoreRefundAppealRequest;
use App\Features\Refunds\Requests\StoreRefundRequest;
use App\Features\Refunds\Resources\RefundRequestResource;
use App\Features\Refunds\Services\RefundService;
use App\Http\Controllers\Controller;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\JsonResponse;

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
                $request->validated('guest_email')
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
                $id, request()->user()->id, request()->query('guest_email'));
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
                request()->user()->id, $ticketId, request()->query('guest_email'));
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
                $request->validated('guest_email')
            );
        } catch (ModelNotFoundException $e) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        } catch (\RuntimeException $e) {
            return $this->runtimeError($e);
        }

        return new RefundRequestResource($refundRequest->loadMissing(['ticket.event', 'appeals']));
    }

    private function runtimeError(\RuntimeException $e): JsonResponse
    {
        $code = $e->getCode() >= 400 && $e->getCode() < 600 ? $e->getCode() : 422;

        return response()->json(['message' => $e->getMessage()], $code);
    }
}
