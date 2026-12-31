import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { fetchUnreadCount, NOTIFICATIONS_CHANGED_EVENT } from '../notificationsApi';

const POLL_MS = 60_000;

/**
 * Header bell with unread badge. Polls once a minute, refreshes when
 * the tab regains focus/visibility, and listens for the in-app
 * notifications-changed event (mark-read, foreground push) so the
 * badge never waits for the next poll. Badge caps at 99+.
 * `to` lets role chrome (admin/organizer) keep the inbox inside
 * its own layout instead of dropping into the attendee shell.
 */
const NotificationBell = ({ className = '', to = '/notifications' }) => {
  const { user } = useAuthContext() || {};
  const [unread, setUnread] = useState(0);
  const inFlight = useRef(false);
  const refreshQueued = useRef(false);

  const refresh = useCallback(async () => {
    if (!user) return;
    // A mark-read/push event during an in-flight poll must not be
    // dropped: queue one follow-up so the badge never stays stale.
    if (inFlight.current) { refreshQueued.current = true; return; }
    inFlight.current = true;
    try {
      setUnread(await fetchUnreadCount());
    } catch {
      // Badge is best-effort; a failed count must not break the header.
    } finally {
      inFlight.current = false;
      if (refreshQueued.current) {
        refreshQueued.current = false;
        void refresh();
      }
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setUnread(0);
      return undefined;
    }
    refresh();
    const interval = setInterval(refresh, POLL_MS);
    const onFocus = () => refresh();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [user, refresh]);

  if (!user) return null;

  const label =
    unread > 0 ? `Notifications, ${unread} unread` : 'Notifications, no unread';

  return (
    <Link
      to={to}
      aria-label={label}
      title="Notifications"
      className={`relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg p-2 text-slate-700 hover:bg-slate-100 ${className}`}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {unread > 0 && (
        <span
          data-testid="notification-badge"
          className="absolute -right-0.5 -top-0.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-[18px] text-white"
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
};

export default NotificationBell;
