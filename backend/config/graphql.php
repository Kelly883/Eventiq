<?php

use App\GraphQL\Handlers\ErrorHandler;
use App\GraphQL\Queries\EventsQuery;
use App\GraphQL\Queries\OrdersQuery;
use App\GraphQL\Queries\TicketsQuery;
use App\GraphQL\Types\EventType;
use App\GraphQL\Types\OrderType;
use App\GraphQL\Types\TicketType;

return [
    'route' => [
        'prefix' => 'graphql',
        'controller' => Rebing\GraphQL\GraphQLController::class.'@query',
        'middleware' => ['api.key', 'throttle:public-api'],
        'group_attributes' => [],
    ],

    'default_schema' => 'default',

    'schemas' => [
        'default' => [
            'query' => [
                'events' => EventsQuery::class,
                'orders' => OrdersQuery::class,
                'tickets' => TicketsQuery::class,
            ],
            'mutation' => [],
            'middleware' => ['api.key'],
            'method' => ['GET', 'POST'],
        ],
    ],

    'types' => [
        'Event' => EventType::class,
        'Order' => OrderType::class,
        'Ticket' => TicketType::class,
    ],

    'error_formatter' => [Rebing\GraphQL\GraphQL::class, 'formatError'],
    'errors_handler' => [ErrorHandler::class, 'handle'],
    'params_key' => 'variables',
    'security' => [
        'query_max_complexity' => (int) env('GRAPHQL_QUERY_MAX_COMPLEXITY', 120),
        'query_max_depth' => (int) env('GRAPHQL_QUERY_MAX_DEPTH', 8),
        // Introspection is a schema-enumeration aid: off in production
        // unless explicitly re-enabled, on elsewhere for tooling.
        'disable_introspection' => env('GRAPHQL_DISABLE_INTROSPECTION', env('APP_ENV', 'production') === 'production'),
    ],
    'pagination' => [
        'default_page_size' => (int) env('GRAPHQL_DEFAULT_PAGE_SIZE', 25),
        'max_page_size' => (int) env('GRAPHQL_MAX_PAGE_SIZE', 100),
        'max_page' => (int) env('GRAPHQL_MAX_PAGE', 1000),
    ],
    'cache' => [
        'ttl' => (int) env('GRAPHQL_QUERY_CACHE_TTL', 120),
    ],
];
