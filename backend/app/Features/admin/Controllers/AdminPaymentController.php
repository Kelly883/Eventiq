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
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class AdminPaymentController extends Controller
{
    /** GET /api/admin/payments — list with status/method/date filters. */
    public function list(Request $request): JsonResponse
    {
        $payments = $this->sortedQuery($request)
            ->paginate(AdminPagination::perPage($request->input('perPage', $request->input('per_page'))));
        $this->attachPendingRefunds($payments->items());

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
        $this->attachPendingRefunds($payments->items());

        $defaultCurrency = PlatformSettings::defaultCurrency();

        $statusRows = $this->filteredQuery($request)
            ->selectRaw('status, currency, count(*) as count, COALESCE(sum(amount),0) as gross, COALESCE(sum(COALESCE(net_amount, CASE WHEN fees IS NOT NULL THEN amount - fees END)),0) as net, COALESCE(sum(fees),0) as fees, COALESCE(sum(refunded_amount),0) as refunded')
            ->groupBy('status', 'currency')
            ->get();

        $byStatus = [];
        $byCurrency = [];
        foreach ($statusRows as $row) {
            $status = $row->status instanceof PaymentStatus ? $row->status->value : (string) $row->status;
            $currency = strtoupper((string) ($row->currency ?: $defaultCurrency));
            $entry = [
                'count' => (int) $row->count,
                'gross' => self::money($row->gross),
                'net' => self::money($row->net),
                'fees' => self::money($row->fees),
                'refunded' => self::money($row->refunded),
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

        // Successful gross only: failed/pending/initiated attempts
        // never collected money, so they must not inflate the
        // by-method gross. Refunded states stay in (money was
        // collected) with the refunded sum shown alongside.
        $byMethod = $this->filteredQuery($request)
            ->whereIn('status', self::SUCCESS_STATES)
            ->selectRaw('COALESCE(payment_method, payment_channel, gateway) as payment_method, currency, count(*) as count, COALESCE(sum(amount),0) as gross, COALESCE(sum(refunded_amount),0) as refunded')
            ->groupByRaw('COALESCE(payment_method, payment_channel, gateway), currency')
            ->get()
            ->map(fn ($row) => [
                'paymentMethod' => $row->payment_method,
                'currency' => strtoupper((string) ($row->currency ?: $defaultCurrency)),
                'count' => (int) $row->count,
                'gross' => self::money($row->gross),
                'refunded' => self::money($row->refunded),
            ])
            ->values();

        $chart = $this->filteredQuery($request)
            ->whereIn('status', self::SUCCESS_STATES)
            ->selectRaw('DATE(created_at) as day, status, currency, count(*) as count, COALESCE(sum(amount),0) as gross, COALESCE(sum(refunded_amount),0) as refunded')
            ->groupBy('day', 'status', 'currency')
            // Bounded: an unfiltered chart grouped by day over all
            // history grows without limit. Latest 366 days of
            // buckets (filters still apply inside that window).
            ->orderByDesc('day')
            ->limit(366 * 10)
            ->get()
            ->sortBy('day')
            ->values()
            ->map(fn ($row) => [
                'day' => (string) $row->day,
                'status' => $row->status instanceof PaymentStatus ? $row->status->value : (string) $row->status,
                'currency' => strtoupper((string) ($row->currency ?: $defaultCurrency)),
                'count' => (int) $row->count,
                'gross' => self::money($row->gross),
                'refunded' => self::money($row->refunded),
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

    /** States where money was actually collected. */
    private const SUCCESS_STATES = ['success', 'refunded', 'partially_refunded'];

    /** Decimal-string money via bcmath — never float. */
    private static function money(mixed $value): string
    {
        $text = trim((string) ($value ?? '0'));
        if ($text === '' || ! is_numeric($text)) {
            return '0.00';
        }
        // SQLite SUM() can return float; number_format only as a
        // last-resort normaliser for exponent notation, bcadd does
        // the actual 2dp rounding on the decimal string.
        if (str_contains($text, 'e') || str_contains($text, 'E')) {
            $text = number_format((float) $text, 2, '.', '');
        }

        return bcadd($text, '0', 2);
    }

    /**
     * Batch-load pending refund requests for the whole page in one
     * query (was one query + 3 schema checks per row in the
     * resource). Attaches `pending_refund` (latest request summary
     * + total pending count) or null to each payment.
     *
     * @param  Payment[]  $payments
     */
    private function attachPendingRefunds(array $payments): void
    {
        foreach ($payments as $payment) {
            $payment->setAttribute('pending_refund', null);
        }
        if ($payments === [] || ! Schema::hasTable('refund_requests')
            || ! Schema::hasColumn('refund_requests', 'payment_id')) {
            return;
        }
        $columns = ['id', 'payment_id'];
        foreach (['refund_amount', 'requested_amount', 'currency', 'reason', 'created_at'] as $col) {
            if (Schema::hasColumn('refund_requests', $col)) {
                $columns[] = $col;
            }
        }
        $query = DB::table('refund_requests')
            ->whereIn('payment_id', array_map(fn (Payment $p) => $p->id, $payments))
            ->where('status', 'pending');
        if (Schema::hasColumn('refund_requests', 'deleted_at')) {
            $query->whereNull('deleted_at');
        }
        if (in_array('created_at', $columns, true)) {
            $query->orderByDesc('created_at');
        }
        $grouped = $query->get($columns)->groupBy(fn ($row) => (string) $row->payment_id);
        foreach ($payments as $payment) {
            $rows = $grouped->get((string) $payment->id);
            if (! $rows || $rows->isEmpty()) {
                continue;
            }
            $latest = $rows->first();
            $payment->setAttribute('pending_refund', [
                'id' => (string) $latest->id,
                'amount' => self::money($latest->refund_amount ?? $latest->requested_amount ?? null),
                'currency' => isset($latest->currency) && $latest->currency
                    ? strtoupper((string) $latest->currency)
                    : ($payment->currency ?? 'NGN'),
                'reason' => $latest->reason ?? null,
                'count' => $rows->count(),
            ]);
        }
    }

    private function sortedQuery(Request $request)
    {
        $sortBy = $request->input('sort_by', 'created_at');
        $sortOrder = $request->input('sort_order', 'desc');

        return $this->filteredQuery($request)
            ->with(['order:id,billing_email,user_id', 'order.user:id,email', 'user:id,email'])
            ->orderBy($sortBy, $sortOrder)->orderBy('id', $sortOrder);
    }

    private function filteredQuery(Request $request)
    {
        $request->validate([
            'status' => ['nullable', 'string', Rule::in(array_column(PaymentStatus::cases(), 'value'))],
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

        if ($request->filled('date_from') && $request->filled('date_to')
            && $request->date('date_from')->gt($request->date('date_to'))) {
            throw ValidationException::withMessages([
                'date_to' => 'The to date must be on or after the from date.',
            ]);
        }

        return Payment::query()
            ->when($request->filled('status'), fn ($q) => $q->byStatus((string) $request->string('status')))
            ->when($request->filled('payment_method'), fn ($q) => $q->byPaymentMethod(trim((string) $request->string('payment_method'))))
            ->when($request->filled('paymentMethod'), fn ($q) => $q->byPaymentMethod(trim((string) $request->string('paymentMethod'))))
            ->when(trim((string) $request->input('search', '')) !== '', function ($q) use ($request) {
                // Case-insensitive on both engines (Postgres LIKE is
                // case-sensitive): LOWER() the column, lower the term.
                $like = LikeSearch::pattern(mb_strtolower(trim((string) $request->string('search'))));
                $q->where(fn ($sub) => $sub
                    ->whereRaw(LikeSearch::clause('LOWER(gateway_reference)'), [$like])
                    ->orWhereRaw(LikeSearch::clause('LOWER(customer_email)'), [$like]));
            })
            ->when($request->filled('date_from'), fn ($q) => $q->whereDate('created_at', '>=', $request->date('date_from')))
            ->when($request->filled('date_to'), fn ($q) => $q->whereDate('created_at', '<=', $request->date('date_to')));
    }
}
