<?php

namespace App\Features\admin\Support;

use Illuminate\Contracts\Pagination\LengthAwarePaginator;
use Illuminate\Http\JsonResponse;

/**
 * The one pagination envelope for admin endpoints (matches the TS
 * PaginatedResponse<T> contract):
 * { data: T[], currentPage, lastPage, perPage, total }
 */
class AdminPagination
{
    public static function response(LengthAwarePaginator $paginator, callable $map, array $extra = []): JsonResponse
    {
        return response()->json(array_merge([
            'data' => collect($paginator->items())->map($map)->values(),
            'currentPage' => $paginator->currentPage(),
            'lastPage' => $paginator->lastPage(),
            'perPage' => $paginator->perPage(),
            'total' => $paginator->total(),
        ], $extra));
    }

    public static function perPage(mixed $value, int $default = 25): int
    {
        $perPage = (int) ($value ?? $default);

        return max(1, min(100, $perPage ?: $default));
    }
}
