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

    /** GET /api/admin/refunds */
    public function index(Request $request)
    {
        $query = RefundRequest::with(['ticket.event', 'user', 'appeals']);

        if ($status = $request->query('status')) {
            $query->where('status', $status);
        }
        if ($eventId = $request->query('event_id')) {
            $query->where('event_id', $eventId);
        }

        return RefundRequestResource::collection($query->latest()->paginate(20));
    }

    /** PUT /api/admin/refunds/{id}/approve */
    public function approve(UpdateRefundRequest $request, string $id)
    {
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
