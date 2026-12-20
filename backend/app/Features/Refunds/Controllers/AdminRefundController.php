<?php

namespace App\Features\Refunds\Controllers;

use App\Features\Refunds\Models\RefundRequest;
use App\Features\Refunds\Requests\UpdateRefundRequest;
use App\Features\Refunds\Resources\RefundRequestResource;
use App\Features\Refunds\Services\RefundService;
use App\Http\Controllers\Controller;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AdminRefundController extends Controller
{
    public function __construct(private RefundService $refundService)
    {
    }

    /**
     * GET /api/admin/refunds?status=&event_id=&search=&reason=&date_from=
     * &date_to=&amount_min=&amount_max=&page=&per_page=
     * search matches reference number, requester name/email, guest
     * email, ticket id. Invalid filters are 422, not silent ignores.
     */
    public function index(Request $request)
    {
        $validated = $request->validate([
            'status' => ['nullable', 'string', 'in:pending,approved,rejected,processing,completed,failed'],
            'event_id' => ['nullable', 'integer', 'min:1'],
            'search' => ['nullable', 'string', 'max:100'],
            'reason' => ['nullable', 'string', 'in:event_cancelled,personal_circumstances,duplicate_purchase,other,payment_issue,policy_violation'],
            'date_from' => ['nullable', 'date'],
            'date_to' => ['nullable', 'date', 'after_or_equal:date_from'],
            'amount_min' => ['nullable', 'numeric', 'min:0'],
            'amount_max' => ['nullable', 'numeric', 'min:0', 'gte:amount_min'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $query = RefundRequest::with(['ticket.event', 'user', 'appeals']);
        if (! empty($validated['status'])) {
            $query->where('status', $validated['status']);
        }
        if (! empty($validated['event_id'])) {
            $query->where('event_id', $validated['event_id']);
        }
        if (! empty($validated['reason'])) {
            $query->where('reason', $validated['reason']);
        }
        if (! empty($validated['date_from'])) {
            $query->whereDate('created_at', '>=', $validated['date_from']);
        }
        if (! empty($validated['date_to'])) {
            $query->whereDate('created_at', '<=', $validated['date_to']);
        }
        if (isset($validated['amount_min'])) {
            $query->where('refund_amount', '>=', $validated['amount_min']);
        }
        if (isset($validated['amount_max'])) {
            $query->where('refund_amount', '<=', $validated['amount_max']);
        }
        if (! empty($validated['search'])) {
            $search = $validated['search'];
            $query->where(function ($q) use ($search) {
                $like = \App\Support\LikeSearch::pattern($search);
                $q->whereRaw(\App\Support\LikeSearch::clause('reference_number'), [$like])
                    ->orWhereRaw(\App\Support\LikeSearch::clause('guest_email'), [$like])
                    ->orWhereHas('user', fn ($u) => $u
                        ->whereRaw(\App\Support\LikeSearch::clause('name'), [$like])
                        ->orWhereRaw(\App\Support\LikeSearch::clause('email'), [$like]));
                if (\Illuminate\Support\Str::isUuid($search)) {
                    $q->orWhere('id', $search)->orWhere('ticket_id', $search);
                }
            });
        }

        return RefundRequestResource::collection(
            $query->latest()->paginate($validated['per_page'] ?? 20)
        );
    }

    /** GET /api/admin/refunds/{id} — detail incl. user/event/ticket. */
    public function show(string $id)
    {
        if (! \Illuminate\Support\Str::isUuid($id)) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        }
        $refundRequest = RefundRequest::with(['ticket.event', 'user', 'event', 'appeals'])
            ->find($id);
        if (! $refundRequest) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        }

        return new RefundRequestResource($refundRequest);
    }

    /** PUT /api/admin/refunds/{id}/approve */
    public function approve(UpdateRefundRequest $request, string $id)
    {
        if (! \Illuminate\Support\Str::isUuid($id)) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        }

        try {
            $refundRequest = $this->refundService->approve(
                $id,
                $request->user()->id,
                $request->validated('approved_amount') !== null
                    ? (float) $request->validated('approved_amount') : null,
                $request->validated('admin_notes')
            );
        } catch (ModelNotFoundException $e) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        } catch (\RuntimeException $e) {
            return $this->runtimeError($e);
        }

        return new RefundRequestResource($refundRequest->loadMissing(['ticket.event', 'appeals']));
    }

    /** PUT /api/admin/refunds/{id}/reject */
    public function reject(UpdateRefundRequest $request, string $id)
    {
        if (! \Illuminate\Support\Str::isUuid($id)) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        }

        try {
            $refundRequest = $this->refundService->reject(
                $id,
                $request->user()->id,
                $request->validated('admin_notes') ?? ''
            );
        } catch (ModelNotFoundException $e) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        } catch (\RuntimeException $e) {
            return $this->runtimeError($e);
        }

        return new RefundRequestResource($refundRequest->loadMissing(['ticket.event', 'appeals']));
    }

    /** POST /api/admin/refunds/{id}/retry */
    public function retry(Request $request, string $id)
    {
        if (! \Illuminate\Support\Str::isUuid($id)) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        }

        try {
            $refundRequest = $this->refundService->retryProcessing($id, $request->user()->id);
        } catch (ModelNotFoundException $e) {
            return response()->json(['message' => 'Refund request not found.'], 404);
        } catch (\RuntimeException $e) {
            return $this->runtimeError($e);
        }

        return new RefundRequestResource($refundRequest->fresh()->loadMissing(['ticket.event', 'appeals']));
    }

    private function runtimeError(\RuntimeException $e): JsonResponse
    {
        $code = $e->getCode() >= 400 && $e->getCode() < 600 ? $e->getCode() : 422;

        return response()->json(['message' => $e->getMessage()], $code);
    }
}
