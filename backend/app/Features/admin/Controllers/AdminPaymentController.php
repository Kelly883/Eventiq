<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Resources\AdminPaymentResource;
use App\Features\admin\Support\AdminPagination;
use App\Features\admin\Support\PlatformSettings;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Enums\PaymentStatus;
use App\Http\Controllers\Controller;
use App\Support\LikeSearch;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AdminPaymentController extends Controller
{
    /** GET /api/admin/payments — list with status/method/date filters. */
    public function list(Request $request): JsonResponse
    {
        $payments = $this->sortedQuery($request)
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
     * Report/chart honour the SAME filters as the list (status,
     * method, search, dates) and are grouped per currency —
     * amounts in different currencies are never summed together.
     * Legacy byStatus gross/net/fees report the platform default
     * currency; byCurrency carries every currency.
     */
    public function index(Request $request): JsonResponse
    {
        $payments = $this->sortedQuery($request)
            ->paginate(AdminPagination::perPage($request->input('perPage', $request->input('per_page'))));

        $defaultCurrency = PlatformSettings::defaultCurrency();

        $statusRows = $this->filteredQuery($request)
            ->selectRaw('status, currency, count(*) as count, COALESCE(sum(amount),0) as gross, COALESCE(sum(net_amount),0) as net, COALESCE(sum(fees),0) as fees, COALESCE(sum(refunded_amount),0) as refunded')
            ->groupBy('status', 'currency')
            ->get();

        $byStatus = [];
        $byCurrency = [];
        foreach ($statusRows as $row) {
            $status = $row->status instanceof PaymentStatus ? $row->status->value : (string) $row->status;
            $currency = strtoupper((string) ($row->currency ?: $defaultCurrency));
            $entry = [
                'count' => (int) $row->count,
                'gross' => number_format((float) $row->gross, 2, '.', ''),
                'net' => number_format((float) $row->net, 2, '.', ''),
                'fees' => number_format((float) $row->fees, 2, '.', ''),
                'refunded' => number_format((float) $row->refunded, 2, '.', ''),
            ];
            $byCurrency[$currency][$status] = $entry;
            if ($currency === $defaultCurrency) {
                $byStatus[$status] = $entry;
            }
        }
        // Statuses present only in other currencies still appear,
        // with zeroed default-currency figures rather than a
        // cross-currency sum.
        foreach ($statusRows as $row) {
            $status = $row->status instanceof PaymentStatus ? $row->status->value : (string) $row->status;
            $byStatus[$status] ??= ['count' => 0, 'gross' => '0.00', 'net' => '0.00', 'fees' => '0.00', 'refunded' => '0.00'];
        }

        $byMethod = $this->filteredQuery($request)
            ->selectRaw('payment_method, currency, count(*) as count, COALESCE(sum(amount),0) as gross')
            ->groupBy('payment_method', 'currency')
            ->get()
            ->map(fn ($row) => [
                'paymentMethod' => $row->payment_method,
                'currency' => strtoupper((string) ($row->currency ?: $defaultCurrency)),
                'count' => (int) $row->count,
                'gross' => number_format((float) $row->gross, 2, '.', ''),
            ])
            ->values();

        $chart = $this->filteredQuery($request)
            ->selectRaw('DATE(created_at) as day, status, currency, count(*) as count, COALESCE(sum(amount),0) as gross')
            ->groupBy('day', 'status', 'currency')
            ->orderBy('day')
            ->get()
            ->map(fn ($row) => [
                'day' => (string) $row->day,
                'status' => $row->status instanceof PaymentStatus ? $row->status->value : (string) $row->status,
                'currency' => strtoupper((string) ($row->currency ?: $defaultCurrency)),
                'count' => (int) $row->count,
                'gross' => number_format((float) $row->gross, 2, '.', ''),
            ])
            ->values();

        return AdminPagination::response(
            $payments,
            fn (Payment $payment) => (new AdminPaymentResource($payment))->toArray($request),
            [
                'report' => [
                    'currency' => $defaultCurrency,
                    'byStatus' => $byStatus,
                    'byCurrency' => $byCurrency,
                    'byMethod' => $byMethod,
                ],
                'chart' => $chart,
            ]
        );
    }

    private function sortedQuery(Request $request)
    {
        $sortBy = $request->input('sort_by', 'created_at');
        $sortOrder = $request->input('sort_order', 'desc');

        return $this->filteredQuery($request)->orderBy($sortBy, $sortOrder)->orderBy('id', $sortOrder);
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
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
            // Step 238 server-side sort whitelist (422 unknown).
            'sort_by' => ['nullable', 'string', 'in:created_at,amount,status,refunded_amount'],
            'sort_order' => ['nullable', 'string', 'in:asc,desc'],
        ]);

        return Payment::query()
            ->when($request->filled('status'), fn ($q) => $q->byStatus((string) $request->string('status')))
            ->when($request->filled('payment_method'), fn ($q) => $q->byPaymentMethod((string) $request->string('payment_method')))
            ->when($request->filled('paymentMethod'), fn ($q) => $q->byPaymentMethod((string) $request->string('paymentMethod')))
            ->when($request->filled('search'), function ($q) use ($request) {
                $like = LikeSearch::pattern((string) $request->string('search'));
                $q->where(fn ($sub) => $sub
                    ->whereRaw(LikeSearch::clause('gateway_reference'), [$like])
                    ->orWhereRaw(LikeSearch::clause('customer_email'), [$like]));
            })
            ->when($request->filled('date_from'), fn ($q) => $q->whereDate('created_at', '>=', $request->date('date_from')))
            ->when($request->filled('date_to'), fn ($q) => $q->whereDate('created_at', '<=', $request->date('date_to')));
    }
}
