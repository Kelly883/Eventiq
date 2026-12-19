import { api } from '../../lib/api';

/**
 * Canonical notifications contract (shared client baseURL already ends
 * in /api, so paths here carry no prefix):
 *   GET    /notifications?page&per_page&unread_only
 *          -> { data: [{id,type,title,body,data:{url},read_at,created_at}],
 *               meta: { unread_count, current_page, last_page, total } }
 *   GET    /notifications/unread-count -> { data: { unread_count } }
 *   PATCH  /notifications/{id}/read
 *   POST   /notifications/read-all
 *   DELETE /users/me/push-tokens { token }   (logout)
 */

export const NOTIFICATIONS_CHANGED_EVENT = 'eventiq:notifications-changed';

export function notifyNotificationsChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED_EVENT));
  }
}

/**
 * Only same-origin absolute paths may be navigated to from a
 * notification payload. Anything else — external URLs, protocol-relative
 * //host, backslash tricks, javascript: schemes, relative paths — is
 * ignored (returns null) so a crafted notification can never send a
 * signed-in user off-site or into a script URL.
 */
export function safeInternalPath(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  if (trimmed.includes('\\')) return null;
  if ([...trimmed].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return null;
  try {
    const parsed = new URL(trimmed, 'https://eventiq.invalid');
    if (parsed.origin !== 'https://eventiq.invalid') return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

function rowsOf(payload) {
  const rows = payload?.data ?? payload;
  return Array.isArray(rows) ? rows : [];
}

export async function fetchNotifications({ page = 1, perPage = 20, unreadOnly = false } = {}) {
  const params = { page, per_page: perPage };
  if (unreadOnly) params.unread_only = 1;
  const res = await api.get('/notifications', { params });
  const meta = res.data?.meta ?? {};
  return {
    items: rowsOf(res.data),
    unreadCount: Number(meta.unread_count ?? 0),
    currentPage: Number(meta.current_page ?? page),
    lastPage: Number(meta.last_page ?? 1),
    total: Number(meta.total ?? rowsOf(res.data).length),
  };
}

export async function fetchUnreadCount() {
  const res = await api.get('/notifications/unread-count');
  const value =
    res.data?.data?.unread_count ?? res.data?.unread_count ?? res.data?.data?.count ?? 0;
  return Number(value) || 0;
}

export async function markNotificationRead(id) {
  await api.patch(`/notifications/${id}/read`);
  notifyNotificationsChanged();
}

export async function markAllNotificationsRead() {
  await api.post('/notifications/read-all');
  notifyNotificationsChanged();
}
