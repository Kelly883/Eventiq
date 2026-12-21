import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import EnablePushButton from '../../push-notifications/components/EnablePushButton';
import {
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  safeInternalPath,
} from '../notificationsApi';

const PER_PAGE = 20;

const formatWhen = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

/**
 * Notifications inbox: paginated list, unread filter + styling,
 * mark-read on open, mark-all, and validated internal deep links only
 * (external URLs in a payload are never navigated to).
 */
const NotificationsInboxPage = () => {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [markingAll, setMarkingAll] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchNotifications({ page, perPage: PER_PAGE, unreadOnly });
      setItems(result.items);
      setUnreadCount(result.unreadCount);
      setLastPage(Math.max(1, result.lastPage));
    } catch {
      setError('Could not load your notifications. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [page, unreadOnly]);

  useEffect(() => {
    load();
  }, [load]);

  const openNotification = async (item) => {
    const target = safeInternalPath(item.data?.url);
    if (!item.read_at) {
      // Optimistic read state; a failed PATCH rolls the row back.
      setItems((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, read_at: new Date().toISOString() } : n)),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
      try {
        await markNotificationRead(item.id);
      } catch {
        setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, read_at: null } : n)));
        setUnreadCount((prev) => prev + 1);
        showToast('Could not mark as read', 'Please try again.', 'error');
        return;
      }
    }
    if (target) navigate(target);
  };

  const markAll = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await markAllNotificationsRead();
      setItems((prev) =>
        prev.map((n) => (n.read_at ? n : { ...n, read_at: new Date().toISOString() })),
      );
      setUnreadCount(0);
      if (unreadOnly) load();
    } catch {
      showToast('Could not mark all as read', 'Please try again.', 'error');
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6 md:p-10">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">Notifications</h1>
          <p className="mt-1 text-sm text-slate-600">
            {unreadCount > 0 ? `${unreadCount} unread` : 'You are all caught up.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={unreadOnly}
            onClick={() => {
              setUnreadOnly((v) => !v);
              setPage(1);
            }}
            className={`rounded-lg border px-3 py-2 text-sm font-medium ${
              unreadOnly
                ? 'border-indigo-600 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Unread only
          </button>
          <button
            type="button"
            onClick={markAll}
            disabled={markingAll || unreadCount === 0}
            className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {markingAll ? 'Marking…' : 'Mark all read'}
          </button>
        </div>
      </div>

      <section className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-800">Push notifications</h2>
        <p className="mb-3 mt-1 text-sm text-slate-500">
          Get ticket and event updates on this device, even when Eventiq is closed.
        </p>
        <EnablePushButton />
      </section>

      {loading ? (
        <div className="space-y-3" aria-busy="true">
          <p className="text-sm text-slate-500">Loading notifications…</p>
          <div className="h-20 animate-pulse rounded-xl bg-slate-100" aria-hidden="true" />
          <div className="h-20 animate-pulse rounded-xl bg-slate-100" aria-hidden="true" />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
          {error}{' '}
          <button type="button" className="font-semibold underline" onClick={load}>
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-10">
          <p className="font-semibold text-slate-800">
            {unreadOnly ? 'No unread notifications' : 'No notifications yet'}
          </p>
          <p className="mt-1 text-sm text-slate-500">
            Ticket updates, reminders and event news will appear here.
          </p>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-sm">
            {items.map((item) => {
              const unread = !item.read_at;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => openNotification(item)}
                    className={`flex w-full items-start gap-3 px-4 py-4 text-left hover:bg-slate-50 ${
                      unread ? 'bg-indigo-50/60' : ''
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`mt-1.5 h-2.5 w-2.5 flex-shrink-0 rounded-full ${
                        unread ? 'bg-indigo-600' : 'bg-slate-200'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={`block text-sm ${
                          unread ? 'font-bold text-slate-900' : 'font-medium text-slate-700'
                        }`}
                      >
                        {item.title || 'Notification'}
                        {unread && <span className="sr-only"> (unread)</span>}
                      </span>
                      {item.body && (
                        <span className="mt-0.5 block break-words text-sm text-slate-600">{item.body}</span>
                      )}
                      <span className="mt-1 block text-xs text-slate-400">
                        {formatWhen(item.created_at)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {lastPage > 1 && (
            <nav className="mt-4 flex flex-wrap items-center justify-between gap-2" aria-label="Notifications pages">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Previous
              </button>
              <span className="text-sm text-slate-500">
                Page {page} of {lastPage}
              </span>
              <button
                type="button"
                disabled={page >= lastPage}
                onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  );
};

export default NotificationsInboxPage;
