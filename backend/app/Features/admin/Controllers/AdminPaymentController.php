<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Resources\AdminPaymentResource;
use App\Features\admin\Support\AdminPagination;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Enums\PaymentStatus;
use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AdminPaymentController extends Controller
{
    /** GET /api/admin/payments — list with status/method/date filters. */
    public function list(Request $request): JsonResponse
    {
        $payments = $this->filteredQuery($request)
            ->orderByDesc('created_at')
            ->paginate(AdminPagination::perPage($request->input('perPage', $request->input('per_page'))));

        return AdminPagination::response(
            $payments,
            fn (Payment $payment) => (new AdminPaymentResource($payment))->toArray($request)
        );
    }

    /**
     * GET /api/admin/payments/reconciliation
     *
     * Paginated AdminPayment list (standard envelope) + report + chart.
     * Previously 500'd whenever a payment existed: the enum-cast status
     * was used as an array key in mapWithKeys.
     */
    public function index(Request $request): JsonResponse
    {
        $payments = $this->filteredQuery($request)
            ->orderByDesc('created_at')
            ->paginate(AdminPagination::perPage($request->input('perPage', $request->input('per_page'))));

        $byStatus = Payment::query()
            ->selectRaw('status, count(*) as count, COALESCE(sum(amount),0) as gross, COALESCE(sum(net_amount),0) as net, COALESCE(sum(fees),0) as fees')
            ->when($request->filled('date_from'), fn ($q) => $q->whereDate('created_at', '>=', $request->date('date_from')))
            ->when($request->filled('date_to'), fn ($q) => $q->whereDate('created_at', '<=', $request->date('date_to')))
            ->groupBy('status')
            ->get()
            ->mapWithKeys(fn ($row) => [
                ($row->status instanceof PaymentStatus ? $row->status->value : (string) $row->status) => [
                    'count' => (int) $row->count,
                    'gross' => number_format((float) $row->gross, 2, '.', ''),
                    'net' => number_format((float) $row->net, 2, '.', ''),
                    'fees' => number_format((float) $row->fees, 2, '.', ''),
                ],
            ]);

        $byMethod = Payment::query()
            ->selectRaw('payment_method, count(*) as count, COALESCE(sum(amount),0) as gross')
            ->when($request->filled('date_from'), fn ($q) => $q->whereDate('created_at', '>=', $request->date('date_from')))
            ->when($request->filled('date_to'), fn ($q) => $q->whereDate('created_at', '<=', $request->date('date_to')))
            ->groupBy('payment_method')
            ->get()
            ->map(fn ($row) => [
                'paymentMethod' => $row->payment_method,
                'count' => (int) $row->count,
                'gross' => number_format((float) $row->gross, 2, '.', ''),
            ])
            ->values();

        $chart = Payment::query()
            ->when($request->filled('date_from'), fn ($q) => $q->whereDate('created_at', '>=', $request->date('date_from')))
            ->when($request->filled('date_to'), fn ($q) => $q->whereDate('created_at', '<=', $request->date('date_to')))
            ->selectRaw('DATE(created_at) as day, status, count(*) as count, COALESCE(sum(amount),0) as gross')
            ->groupBy('day', 'status')
            ->orderBy('day')
            ->get()
            ->map(fn ($row) => [
                'day' => (string) $row->day,
                'status' => $row->status instanceof PaymentStatus ? $row->status->value : (string) $row->status,
                'count' => (int) $row->count,
                'gross' => number_format((float) $row->gross, 2, '.', ''),
            ])
            ->values();

        return AdminPagination::response(
            $payments,
            fn (Payment $payment) => (new AdminPaymentResource($payment))->toArray($request),
            [
                'report' => [
                    'byStatus' => $byStatus,
                    'byMethod' => $byMethod,
                ],
                'chart' => $chart,
            ]
        );
    }

    private function filteredQuery(Request $request)
    {
        $request->validate([
            'status' => ['nullable', 'string', 'max:50'],
            'payment_method' => ['nullable', 'string', 'max:50'],
            'paymentMethod' => ['nullable', 'string', 'max:50'],
            'search' => ['nullable', 'string', 'max:255'],
            'date_from' => ['nullable', 'date'],
            'date_to' => ['nullable', 'date'],
        ]);

        return Payment::query()
            ->when($request->filled('status'), fn ($q) => $q->byStatus((string) $request->string('status')))
            ->when($request->filled('payment_method'), fn ($q) => $q->byPaymentMethod((string) $request->string('payment_method')))
            ->when($request->filled('paymentMethod'), fn ($q) => $q->byPaymentMethod((string) $request->string('paymentMethod')))
            ->when($request->filled('search'), function ($q) use ($request) {
                $like = '%'.$request->string('search').'%';
                $q->where(fn ($sub) => $sub
                    ->where('gateway_reference', 'like', $like)
                    ->orWhere('customer_email', 'like', $like));
            })
            ->when($request->filled('date_from'), fn ($q) => $q->whereDate('created_at', '>=', $request->date('date_from')))
            ->when($request->filled('date_to'), fn ($q) => $q->whereDate('created_at', '<=', $request->date('date_to')));
    }
}
