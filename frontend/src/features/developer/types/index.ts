// Mirrors the wire format of the developer-portal API exactly
// (snake_case resources + {data, meta, links} envelope).
// Enum unions/const arrays are checked against PHP by check:enums.

export type ApiKeyScope =
  | 'events:read'
  | 'events:write'
  | 'orders:read'
  | 'orders:write'
  | 'tickets:read'
  | 'tickets:write';

export const API_KEY_SCOPES = [
  'events:read',
  'events:write',
  'orders:read',
  'orders:write',
  'tickets:read',
  'tickets:write',
] as const;

export type WebhookEvent =
  | 'order.created'
  | 'order.updated'
  | 'ticket.issued'
  | 'ticket.checked_in'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'refund.processed'
  | 'event.created'
  | 'event.updated';

export const WEBHOOK_EVENTS = [
  'order.created',
  'order.updated',
  'ticket.issued',
  'ticket.checked_in',
  'payment.succeeded',
  'payment.failed',
  'refund.processed',
  'event.created',
  'event.updated',
] as const;

export type WebhookStatus = 'active' | 'inactive' | 'failed' | 'disabled';

export const WEBHOOK_STATUSES = ['active', 'inactive', 'failed', 'disabled'] as const;

export type DeliveryStatus = 'pending' | 'success' | 'failed' | 'error';

export const DELIVERY_STATUSES = ['pending', 'success', 'failed', 'error'] as const;

export interface ApiKey {
  readonly id: number;
  readonly organizer_id: number;
  readonly name: string;
  readonly description: string | null;
  readonly key_prefix: string | null;
  readonly scopes: ApiKeyScope[];
  readonly revoked_at: string | null;
  readonly expires_at: string | null;
  readonly last_used_at: string | null;
  readonly rate_limit: number | null;
  readonly rate_limit_period: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface Webhook {
  readonly id: string;
  readonly organizer_id: number | null;
  readonly url: string;
  readonly description: string | null;
  readonly subscribed_events: WebhookEvent[];
  readonly status: WebhookStatus;
  readonly failure_count: number;
  readonly last_success_at: string | null;
  readonly last_failure_at: string | null;
  readonly timeout_seconds: number;
  readonly retry_policy: Record<string, unknown> | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly delivery_logs_count?: number;
  // Present exactly once, in the create / rotate-secret responses only.
  readonly secret?: string;
}

export interface WebhookDeliveryLog {
  readonly id: string;
  readonly webhook_id: string;
  readonly event_id: string;
  readonly event: string;
  readonly attempt_number: number;
  readonly payload: Record<string, unknown>;
  readonly status: DeliveryStatus;
  readonly response_code: number | null;
  readonly response_body: string | null;
  readonly error_message: string | null;
  readonly duration_ms: number | null;
  readonly created_at: string;
}

export interface ApiLog {
  readonly id: string;
  readonly action: string;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly status: string | null;
  readonly source: string | null;
  readonly path: string | null;
  readonly ipAddress: string | null;
  readonly createdAt: string | null;
}

export interface PaginatedResponse<T> {
  readonly data: T[];
  readonly meta: {
    readonly current_page: number;
    readonly last_page: number;
    readonly per_page: number;
    readonly total: number;
  };
  readonly links: {
    readonly first: string | null;
    readonly last: string | null;
    readonly prev: string | null;
    readonly next: string | null;
  };
}

export type ApiKeyListResponse = PaginatedResponse<ApiKey>;
export type WebhookListResponse = PaginatedResponse<Webhook>;
export type WebhookDeliveryLogListResponse = PaginatedResponse<WebhookDeliveryLog>;
export type ApiLogListResponse = PaginatedResponse<ApiLog>;
