import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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

/** Relative time for the card meta line; full timestamp stays in title=. */
const relativeWhen = (value, now = Date.now()) => {
  if (!value) return '';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return '';
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(then).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

/**
 * Icon chip per notification type. Backend `type` is free-form, so match
 * on keywords and fall back to a bell — never invent a category.
 */
const TYPE_ICONS = [
  { match: /ticket|order|checkout/, path: 'M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2.5 2.5 0 0 0 0 5v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2.5 2.5 0 0 0 0-5Z M13 5v2 M13 11v2 M13 17v2', chip: 'bg-indigo-100 text-indigo-700' },
  { match: /payment|payout|refund|money/, path: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M3 10h18', chip: 'bg-emerald-100 text-emerald-700' },
  { match: /reminder|event|calendar/, path: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z M3 10h18 M8 3v4 M16 3v4', chip: 'bg-violet-100 text-violet-700' },
  { match: /fraud|security|alert|failure/, path: 'M12 3 2.5 20h19Z M12 10v4 M12 17.5v.5', chip: 'bg-rose-100 text-rose-700' },
  { match: /promo|offer|news/, path: 'M4 11v3l14 5V6L4 11Z M4 14v4a2 2 0 0 0 2 2h1', chip: 'bg-amber-100 text-amber-700' },
];
const DEFAULT_ICON = {
  path: 'M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6 M10 20a2 2 0 0 0 4 0',
  chip: 'bg-slate-100 text-slate-600',
};
const iconFor = (type) =>
  TYPE_ICONS.find((entry) => entry.match.test(String(type || '').toLowerCase())) || DEFAULT_ICON;

const TypeIcon = ({ type }) => {
  const icon = iconFor(type);
  return (
    <span
      aria-hidden="true"
      data-testid="notification-type-icon"
      className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl ${icon.chip}`}
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d={icon.path} />
      </svg>
    </span>
  );
};

/**
 * Notifications inbox: gradient hero with real counts (meta.total /
 * meta.unread_count; read = total - unread, never invented), All/Unread
 * segmented filter, mark-read on open, mark-all, validated internal
 * deep links only.
 */
const NotificationsInboxPage = () => {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [totalCount, setTotalCount] = useState(null);
  const [page, setPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [markingAll, setMarkingAll] = useState(false);
  const loadSeqRef = useRef(0);
  const openingRef = useRef(new Set());

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await fetchNotifications({ page, perPage: PER_PAGE, unreadOnly });
      // Filter/page races: only the latest request may paint, so the
      // unread badge/counts never revert to a stale response.
      if (seq !== loadSeqRef.current) return;
      setItems(result.items);
      setUnreadCount(result.unreadCount);
      // meta.total is the filtered total; only All view total is inbox total.
      if (!unreadOnly) setTotalCount(result.total);
      setLastPage(Math.max(1, result.lastPage));
    } catch {
      if (seq === loadSeqRef.current) setError('Could not load your notifications. Please try again.');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [page, unreadOnly]);

  useEffect(() => {
    load();
  }, [load]);

  const openNotification = async (item) => {
    if (openingRef.current.has(item.id)) return;
    openingRef.current.add(item.id);
    try {
    const target = safeInternalPath(item.data?.url);
    if (!item.read_at) {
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
    } finally {
      openingRef.current.delete(item.id);
    }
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

  const selectFilter = (nextUnreadOnly) => {
    if (nextUnreadOnly === unreadOnly) return;
    setUnreadOnly(nextUnreadOnly);
    setPage(1);
  };

  const readCount = totalCount === null ? null : Math.max(0, totalCount - unreadCount);
  const stats = [
    { label: 'Total', value: totalCount },
    { label: 'Unread', value: unreadCount },
    { label: 'Read', value: readCount },
  ];

  // Demoted below the inbox: enabling push is secondary to reading mail.
  const pushSection = (
    <section className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-slate-800">Push notifications</h2>
        <p className="mt-0.5 text-sm text-slate-500">
          Get ticket and event updates on this device, even when EventIQ is closed.
        </p>
      </div>
      <EnablePushButton />
    </section>
  );

  return (
    <div className="mx-auto w-full max-w-4xl overflow-x-clip p-4 pb-24 sm:p-6 sm:pb-24 md:p-10 md:pb-10">
      <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-indigo-500 p-5 text-white shadow-lg shadow-indigo-200 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Notifications</h1>
            <p className="mt-1 text-sm text-white/85">
              {loading ? 'Loading your notifications…' : error ? 'Could not load notifications.' : unreadCount > 0 ? `${unreadCount} unread` : 'You are all caught up.'}
            </p>
          </div>
          {unreadCount > 0 && (
          <button
            type="button"
            onClick={markAll}
            disabled={markingAll || unreadCount === 0}
            className="inline-flex min-h-[44px] shrink-0 items-center rounded-xl bg-white px-4 py-2 text-sm font-semibold text-indigo-700 shadow-sm transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {markingAll ? 'Marking…' : 'Mark all read'}
          </button>
          )}
        </div>
        <dl className="mt-5 grid grid-cols-3 gap-2 sm:gap-3" aria-label="Notification counts">
          {stats.map((stat) => (
            <div key={stat.label} className="rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
              <dd className="text-xl font-extrabold leading-none sm:text-2xl">
                {stat.value === null ? '—' : stat.value}
              </dd>
              <dt className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-white/80">
                {stat.label}
              </dt>
            </div>
          ))}
        </dl>
      </section>

      {!(totalCount === 0 && !unreadOnly) && (
      <div
        role="tablist"
        aria-label="Filter notifications"
        className="mb-4 grid grid-cols-2 gap-1 rounded-2xl border border-slate-200 bg-white p-1 shadow-sm"
      >
        {[
          { label: totalCount === null ? 'All' : `All (${totalCount})`, value: false },
          { label: `Unread (${unreadCount})`, value: true },
        ].map((tab) => (
          <button
            key={tab.value ? 'unread' : 'all'}
            type="button"
            role="tab"
            aria-selected={unreadOnly === tab.value}
            onClick={() => selectFilter(tab.value)}
            className={`min-h-[44px] rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
              unreadOnly === tab.value
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      )}


      {loading ? (
        <div className="space-y-3" aria-busy="true">
          <p className="text-sm text-slate-500">Loading notifications…</p>
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4" aria-hidden="true">
              <div className="h-10 w-10 animate-pulse rounded-xl bg-slate-100" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-3.5 w-2/5 animate-pulse rounded bg-slate-100" />
                <div className="h-3.5 w-4/5 animate-pulse rounded bg-slate-100" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-5 text-center shadow-sm" role="alert">
          <p className="font-semibold text-red-800">Notifications unavailable</p>
          <p className="mt-1 text-sm text-red-700">{error}</p>
          <button
            type="button"
            className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700"
            onClick={load}
          >
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-10">
          <span aria-hidden="true" className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-500">
            <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d={DEFAULT_ICON.path} />
            </svg>
          </span>
          <p className="mt-4 font-semibold text-slate-800">
            {unreadOnly ? 'No unread notifications' : 'No notifications yet'}
          </p>
          <p className="mx-auto mt-1 max-w-sm text-sm text-slate-500">
            {unreadOnly
              ? 'You have read everything. New updates will show up here as unread.'
              : 'Ticket updates, reminders and event news will appear here.'}
          </p>
          {!unreadOnly && (
            <Link
              to="/events"
              className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
            >
              Browse Events
            </Link>
          )}
          {unreadOnly && (
            <button
              type="button"
              onClick={() => selectFilter(false)}
              className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Show all notifications
            </button>
          )}
        </div>
      ) : (
        <>
          <ul className="space-y-3">
            {items.map((item) => {
              const unread = !item.read_at;
              const target = safeInternalPath(item.data?.url);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => openNotification(item)}
                    className={`flex min-h-[44px] w-full items-start gap-3 rounded-2xl border p-4 text-left shadow-sm transition-colors hover:border-indigo-200 hover:bg-indigo-50/40 ${
                      unread ? 'border-indigo-200 bg-indigo-50/60' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <TypeIcon type={item.type} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-start gap-2">
                        <span
                          className={`min-w-0 flex-1 break-words text-sm ${
                            unread ? 'font-bold text-slate-900' : 'font-medium text-slate-700'
                          }`}
                        >
                          {item.title || 'Notification'}
                          {unread && <span className="sr-only"> (unread)</span>}
                        </span>
                        {unread && (
                          <span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 flex-shrink-0 rounded-full bg-indigo-600" />
                        )}
                      </span>
                      {item.body && (
                        <span className="mt-0.5 block break-words text-sm text-slate-600">{item.body}</span>
                      )}
                      <span className="mt-1.5 block text-xs text-slate-400" title={formatWhen(item.created_at)}>
                        {relativeWhen(item.created_at)}
                      </span>
                    </span>
                    {target && (
                      <span aria-hidden="true" className="mt-1 flex-shrink-0 text-slate-300">
                        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="m9 6 6 6-6 6" />
                        </svg>
                      </span>
                    )}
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
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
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
                className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Next
              </button>
            </nav>
          )}
        </>
      )}
      {pushSection}
    </div>
  );
};

export default NotificationsInboxPage;
