import { api } from '../../../lib/api';
import { friendlyErrorMessage } from '../../../lib/friendlyError';

/**
 * Attendee account API — canonical contract implemented by the backend.
 * The shared client's baseURL already ends in /api, so paths here carry
 * no /api prefix (existing convention everywhere else in the app).
 */

export interface UserProfile {
  id: number | string;
  name: string;
  email: string;
  phone: string | null;
  avatar_url: string | null;
  email_verified_at: string | null;
  /** Backend may also send the legacy boolean; either signal means verified. */
  email_verified?: boolean | null;
  created_at: string | null;
  roles: string[];
}

export interface UserSession {
  id: number | string;
  device_name: string | null;
  ip_address: string | null;
  user_agent: string | null;
  last_used_at: string | null;
  created_at: string | null;
  is_current: boolean;
}

export interface UserOrder {
  id: number | string;
  reference?: string | null;
  status?: string | null;
  total?: number | string | null;
  currency?: string | null;
  created_at?: string | null;
  event?: { id?: number | string; title?: string | null } | null;
  event_title?: string | null;
  items_count?: number | null;
  [key: string]: unknown;
}

export interface NotificationPreferences {
  email_ticket_updates: boolean;
  email_event_reminders: boolean;
  email_marketing: boolean;
  push_notifications_enabled: boolean;
  push_ticket_updates: boolean;
  push_event_reminders: boolean;
  push_checkin_alerts: boolean;
  push_marketing: boolean;
}

export const NOTIFICATION_PREFERENCE_KEYS = [
  'email_ticket_updates',
  'email_event_reminders',
  'email_marketing',
  'push_notifications_enabled',
  'push_ticket_updates',
  'push_event_reminders',
  'push_checkin_alerts',
  'push_marketing',
] as const satisfies readonly (keyof NotificationPreferences)[];

/** Single verified derivation so Account and Notifications never disagree. */
export function isEmailVerified(profile: Pick<UserProfile, 'email_verified_at' | 'email_verified'> | null | undefined): boolean {
  return Boolean(profile?.email_verified_at || profile?.email_verified);
}

const unwrap = <T,>(data: unknown): T => {
  if (data && typeof data === 'object' && 'data' in (data as Record<string, unknown>)) {
    return (data as { data: T }).data;
  }
  return data as T;
};

export async function fetchProfile(): Promise<UserProfile> {
  const response = await api.get('/users/me/profile');
  return unwrap<UserProfile>(response.data);
}

export async function updateProfile(payload: {
  name: string;
  phone: string | null;
}): Promise<UserProfile> {
  const response = await api.patch('/users/me/profile', payload);
  return unwrap<UserProfile>(response.data);
}

export async function uploadAvatar(file: File): Promise<UserProfile> {
  const form = new FormData();
  form.append('avatar', file);
  const response = await api.post('/users/me/avatar', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return unwrap<UserProfile>(response.data);
}

export async function requestEmailChange(payload: {
  email: string;
  password: string;
}): Promise<{ message?: string }> {
  const response = await api.post('/users/me/email/change', payload);
  return unwrap(response.data);
}

export async function verifyEmailChange(token: string): Promise<{ message?: string }> {
  const response = await api.post('/users/me/email/verify', { token });
  return unwrap(response.data);
}

export async function changePassword(payload: {
  current_password: string;
  password: string;
  password_confirmation: string;
}): Promise<{ message?: string }> {
  const response = await api.post('/users/me/password', payload);
  return unwrap(response.data);
}

export async function fetchSessions(): Promise<UserSession[]> {
  const response = await api.get('/users/me/sessions');
  const data = unwrap<unknown>(response.data);
  return Array.isArray(data) ? (data as UserSession[]) : [];
}

export async function revokeSession(id: number | string): Promise<void> {
  await api.delete(`/users/me/sessions/${encodeURIComponent(String(id))}`);
}

export async function fetchOrders(page = 1): Promise<{
  orders: UserOrder[];
  currentPage: number;
  lastPage: number;
  total: number;
}> {
  const response = await api.get('/users/me/orders', { params: { page } });
  const body = (response.data ?? {}) as {
    data?: UserOrder[];
    meta?: { current_page?: number; last_page?: number; total?: number };
  };
  return {
    orders: Array.isArray(body.data) ? body.data : [],
    currentPage: body.meta?.current_page ?? page,
    lastPage: body.meta?.last_page ?? 1,
    total: body.meta?.total ?? (Array.isArray(body.data) ? body.data.length : 0),
  };
}

/** Download the account export as a JSON file via the shared client. */
export async function downloadAccountExport(): Promise<void> {
  const response = await api.get('/users/me/export', { responseType: 'blob' });
  const blob =
    response.data instanceof Blob
      ? response.data
      : new Blob([JSON.stringify(response.data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = 'eventiq-account-export.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function deleteAccount(password: string): Promise<void> {
  await api.delete('/users/me', { data: { password } });
}

export async function fetchNotificationPreferences(): Promise<NotificationPreferences> {
  const response = await api.get('/users/me/notification-preferences');
  const data = unwrap<Partial<NotificationPreferences>>(response.data) ?? {};
  // Server state is the source of truth; missing keys default on for
  // transactional mail/push and off for marketing.
  return {
    email_ticket_updates: data.email_ticket_updates ?? true,
    email_event_reminders: data.email_event_reminders ?? true,
    email_marketing: data.email_marketing ?? false,
    push_notifications_enabled: data.push_notifications_enabled ?? true,
    push_ticket_updates: data.push_ticket_updates ?? true,
    push_event_reminders: data.push_event_reminders ?? true,
    push_checkin_alerts: data.push_checkin_alerts ?? true,
    push_marketing: data.push_marketing ?? false,
  };
}

export async function updateNotificationPreferences(
  payload: Partial<NotificationPreferences>,
): Promise<Partial<NotificationPreferences>> {
  const response = await api.patch('/users/me/notification-preferences', payload);
  const data = unwrap<Partial<NotificationPreferences>>(response.data);
  // Whatever the server echoes is authoritative for those keys; the
  // caller merges it over its optimistic state. A bare success
  // response echoes nothing and the optimistic value stands.
  if (data && typeof data === 'object') {
    const echoed: Partial<NotificationPreferences> = {};
    for (const key of NOTIFICATION_PREFERENCE_KEYS) {
      if (typeof data[key] === 'boolean') echoed[key] = data[key];
    }
    return echoed;
  }
  return {};
}

/** Laravel 422 shape: { message, errors: { field: [msg, ...] } }. */
export function extractFieldErrors(error: unknown): Record<string, string> {
  const errors = (error as { response?: { data?: { errors?: Record<string, unknown> } } })
    ?.response?.data?.errors;
  if (!errors || typeof errors !== 'object') return {};
  const mapped: Record<string, string> = {};
  for (const [field, messages] of Object.entries(errors)) {
    if (Array.isArray(messages) && messages.length > 0) mapped[field] = String(messages[0]);
    else if (typeof messages === 'string') mapped[field] = messages;
  }
  return mapped;
}

export function extractErrorMessage(error: unknown, fallback: string): string {
  // PRD 313: friendly mapping; validation (400/422) messages are kept,
  // raw 5xx/provider/axios text never reaches the UI.
  return friendlyErrorMessage(error as never, fallback, {
    429: 'Too many requests, please wait a moment and try again.',
  });
}
