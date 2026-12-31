<?php

namespace App\Features\Refunds\Controllers;

use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Support\Facades\Log;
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
            'page' => ['nullable', 'integer', 'min:1', 'max:1000'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            // Step 236: server-side sort whitelist (422 unknown) and
            // keyset cursor pagination; offset page/per_page remains
            // the default for existing callers.
            'sort_by' => ['nullable', 'string', 'in:created_at,refund_amount,original_amount,status'],
            'sort_order' => ['nullable', 'string', 'in:asc,desc'],
            'pagination' => ['nullable', 'string', 'in:offset,cursor'],
            'cursor' => ['nullable', 'string', 'max:512'],
        ]);

        $query = $this->filteredQuery($validated);
        $sortBy = $validated['sort_by'] ?? 'created_at';
        $sortOrder = $validated['sort_order'] ?? 'desc';
        $perPage = $validated['per_page'] ?? 20;

        if (($validated['pagination'] ?? null) === 'cursor' || ! empty($validated['cursor'])) {
            if (! empty($validated['cursor'])) {
                $decoded = json_decode((string) base64_decode($validated['cursor'], true), true);
                if (! is_array($decoded) || ! array_key_exists('v', $decoded) || empty($decoded['id'])
                    || ! \Illuminate\Support\Str::isUuid((string) $decoded['id'])) {
                    throw \Illuminate\Validation\ValidationException::withMessages([
                        'cursor' => ['The cursor is invalid.'],
                    ]);
                }
                $op = $sortOrder === 'asc' ? '>' : '<';
                $query->where(function ($q) use ($sortBy, $op, $decoded) {
                    $q->where($sortBy, $op, $decoded['v'])
                        ->orWhere(fn ($inner) => $inner->where($sortBy, $decoded['v'])->where('id', $op, $decoded['id']));
                });
            }
            $rows = $query->orderBy($sortBy, $sortOrder)->orderBy('id', $sortOrder)
                ->limit($perPage + 1)->get();
            $hasMore = $rows->count() > $perPage;
            $pageRows = $rows->take($perPage);
            $last = $pageRows->last();
            $nextCursor = $hasMore && $last
                ? base64_encode(json_encode([
                    'v' => $sortBy === 'created_at'
                        ? $last->created_at?->toDateTimeString() : (string) $last->{$sortBy},
                    'id' => $last->id,
                ])) : null;
            $paginated = null;
            $cursorMeta = [
                'per_page' => $perPage,
                'total' => $this->filteredQuery($validated)->count(),
                'next_cursor' => $nextCursor,
                'has_more' => $hasMore,
            ];
        } else {
            $paginated = $query->orderBy($sortBy, $sortOrder)->orderBy('id', $sortOrder)
                ->paginate($perPage);
            $pageRows = null;
            $cursorMeta = null;
        }

        // PRD 209 real aggregates over the whole filtered set (not the
        // page): pending count/amount, approval rate among decided
        // requests, average days to completion, method breakdown.
        // Audit #63 residual: this was 4+ separate full-set aggregate
        // queries (by-status, avg, by-method, pending sum), each
        // carrying the page query's eager loads. One grouped query
        // (status x method, no eager loads) derives all of them;
        // avg days is duration-sum / completed-count in SQL.
        $driver = \Illuminate\Support\Facades\DB::connection()->getDriverName();
        $durationExpr = match ($driver) {
            'pgsql' => 'EXTRACT(EPOCH FROM (completed_at - created_at)) / 86400',
            'mysql', 'mariadb' => 'TIMESTAMPDIFF(SECOND, created_at, completed_at) / 86400',
            default => 'julianday(completed_at) - julianday(created_at)',
        };
        $aggRows = $this->filteredQuery($validated)->setEagerLoads([])
            ->selectRaw('status, refund_method, COUNT(*) as c')
            ->selectRaw("COALESCE(SUM(CASE WHEN status = 'pending' THEN refund_amount ELSE 0 END), 0) as pending_amount")
            ->selectRaw("COALESCE(SUM(CASE WHEN status = 'completed' AND completed_at IS NOT NULL THEN ({$durationExpr}) ELSE 0 END), 0) as duration_days_sum")
            ->selectRaw("SUM(CASE WHEN status = 'completed' AND completed_at IS NOT NULL THEN 1 ELSE 0 END) as completed_count")
            ->groupBy('status', 'refund_method')
            ->get();
        $byStatus = [];
        $byMethod = [];
        $pendingAmount = 0.0;
        $durationSum = 0.0;
        $completedCount = 0;
        foreach ($aggRows as $row) {
            $status = $row->status?->value ?? $row->status;
            $method = $row->refund_method?->value ?? $row->refund_method;
            $byStatus[$status] = ($byStatus[$status] ?? 0) + (int) $row->c;
            $byMethod[$method] = ($byMethod[$method] ?? 0) + (int) $row->c;
            $pendingAmount += (float) $row->pending_amount;
            $durationSum += (float) $row->duration_days_sum;
            $completedCount += (int) $row->completed_count;
        }
        $decided = array_sum(array_intersect_key($byStatus,
            array_flip(['approved', 'processing', 'completed', 'failed', 'rejected'])));
        $approvedish = $decided - ($byStatus['rejected'] ?? 0);
        $avgDays = $completedCount > 0 ? round($durationSum / $completedCount, 2) : null;

        $collection = $paginated
            ? RefundRequestResource::collection($paginated)
            : RefundRequestResource::collection($pageRows);

        return $collection->additional(array_filter([
            'meta' => $cursorMeta,
            'summary' => [
                'pending_count' => $byStatus['pending'] ?? 0,
                'pending_amount' => number_format($pendingAmount, 2, '.', ''),
                'failed_count' => $byStatus['failed'] ?? 0,
                'approval_rate' => $decided > 0 ? round($approvedish / $decided * 100, 1) : null,
                'avg_processing_days' => $avgDays,
                'by_status' => $byStatus,
                'by_method' => $byMethod,
            ],
        ], fn ($v) => $v !== null));
    }

    private function filteredQuery(array $validated, bool $forExport = false)
    {
        // Export only needs the buyer email (audit #63): slim eager
        // load + column list instead of ticket/event/appeals per row.
        $query = $forExport
            ? RefundRequest::with(['user:id,email'])->select([
                'id', 'reference_number', 'ticket_id', 'event_id', 'user_id',
                'guest_email', 'refund_amount', 'currency', 'reason',
                'refund_method', 'status', 'created_at', 'completed_at',
            ])
            : RefundRequest::with(['ticket.event', 'user', 'appeals']);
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

        return $query;
    }

    /** GET /api/admin/refunds/export — CSV of the filtered set, capped. */
    public function export(Request $request)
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
        ]);

        // #63 residual: chunking alone still built the whole CSV as
        // one in-memory string. Stream it: rows are written per
        // chunk and never accumulated. Audit-log first with the
        // capped row count (who/when/filters/count, never rows).
        $rowCount = min(5000, $this->filteredQuery($validated, forExport: true)->count());
        try {
            app(\App\Features\Compliance\Services\AuditLogService::class)->log(
                'refund.export', 'refund_request', null,
                ['filters' => $validated, 'row_count' => $rowCount],
                $request->user()?->id,
            );
        } catch (\Throwable) {
        }

        return response()->streamDownload(function () use ($validated) {
            $out = fopen('php://output', 'w');
            fwrite($out, "reference,ticket_id,event_id,buyer_email,amount,currency,reason,method,status,submitted_at,completed_at\n");
            $exported = 0;
            $this->filteredQuery($validated, forExport: true)->latest()->limit(5000)
                ->chunk(500, function ($rows) use ($out, &$exported) {
                    foreach ($rows as $r) {
                        if ($exported >= 5000) {
                            return false; // chunk() overrides limit(); enforce cap here
                        }
                        $exported++;
                        $cells = [
                            $r->reference_number, $r->ticket_id, $r->event_id,
                            $r->user?->email ?? $r->guest_email,
                            number_format((float) $r->refund_amount, 2, '.', ''), $r->currency,
                            $r->reason?->value ?? $r->reason, $r->refund_method?->value ?? $r->refund_method,
                            $r->status?->value ?? $r->status,
                            $r->created_at?->toIso8601String(), $r->completed_at?->toIso8601String(),
                        ];
                        fwrite($out, implode(',', array_map(function ($c) {
                            $text = (string) ($c ?? '');
                            // Spreadsheet formula-injection guard (PRD
                            // 291): a buyer email/reference starting
                            // =,+,-,@ must not execute when opened.
                            if (preg_match('/^\s*[=+\-@|]/', $text)) {
                                $text = "'".$text;
                            }

                            return '"'.str_replace('"', '""', $text).'"';
                        }, $cells))."\n");
                    }
                });
            fclose($out);
        }, 'refunds-export.csv', ['Content-Type' => 'text/csv']);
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
        // Detail goes to the log, never the response: exception
        // text can carry internal state (amounts, statuses, ids).
        Log::warning('refund request failed', ['error' => $e->getMessage(), 'code' => $code]);

        return response()->json(['message' => 'The refund request could not be completed.'], $code);
    }
}
