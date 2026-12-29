<?php

namespace App\GraphQL\Concerns;

use GraphQL\Type\Definition\Type;

/**
 * Bounded pagination for GraphQL list queries.
 *
 * These queries previously returned ->get()->all() with no limit:
 * an organizer with 100k orders/tickets got (and the server built)
 * the whole table in one response. `first` defaults to the
 * configured page size and is clamped to the configured maximum;
 * `page` is 1-based. Existing clients sending no args keep working
 * and now receive the first page instead of everything.
 */
trait BoundedPagination
{
    public function args(): array
    {
        return [
            'first' => [
                'type' => Type::int(),
                'description' => 'Page size (clamped to the server maximum).',
            ],
            'page' => [
                'type' => Type::int(),
                'description' => '1-based page number.',
            ],
        ];
    }

    /** @return array{0: int, 1: int} [limit, offset] */
    protected function paginationBounds(array $args): array
    {
        $max = max(1, (int) config('graphql.pagination.max_page_size', 100));
        $default = max(1, min($max, (int) config('graphql.pagination.default_page_size', 25)));

        $limit = isset($args['first']) ? max(1, min($max, (int) $args['first'])) : $default;
        $page = isset($args['page']) ? max(1, min(1000, (int) $args['page'])) : 1; // cap deep-offset cost

        return [$limit, ($page - 1) * $limit];
    }
}
