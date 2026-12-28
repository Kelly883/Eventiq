import React, { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { useOfflineSyncStore } from '../../offline/services/offlineSyncStore';

/**
 * PRD 261 sync status: green Synced / yellow Syncing / red Offline,
 * with a pending-check-ins badge whenever scans are still queued.
 */
export const SyncStatusPill = () => {
  const isOnline = useOfflineSyncStore((state) => state.isOnline);
  const isSyncing = useOfflineSyncStore((state) => state.isSyncing);
  const queue = useOfflineSyncStore((state) => state.queue);
  const pending = queue?.length ?? 0;
  const status = !isOnline
    ? { label: 'Offline', dot: 'bg-red-500', classes: 'bg-red-50 text-red-700 border-red-200' }
    : isSyncing || pending > 0
      ? { label: 'Syncing', dot: 'bg-amber-400', classes: 'bg-amber-50 text-amber-800 border-amber-200' }
      : { label: 'Synced', dot: 'bg-green-500', classes: 'bg-green-50 text-green-700 border-green-200' };
  return (
    <span
      role="status"
      aria-label={`Sync status: ${status.label}${pending > 0 ? `, ${pending} pending check-in${pending === 1 ? '' : 's'}` : ''}`}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${status.classes}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${status.dot}`} />
      {status.label}
      {pending > 0 && (
        <span aria-hidden="true" className="rounded-full bg-white/70 px-1.5 py-0.5 text-xs font-bold">
          {pending} pending
        </span>
      )}
    </span>
  );
};

/** PRD 261 help modal: camera, offline mode, manual entry, support. */
export const CheckInHelpModal = ({ onClose }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-label="Check-in help">
    <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-lg font-bold text-slate-900">Check-in help</h2>
        <button type="button" onClick={onClose} aria-label="Close help" className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg px-2 py-1 text-slate-500 hover:bg-slate-100"><svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
      </div>
      <div className="mt-4 space-y-4 text-sm text-slate-600">
        <section>
          <h3 className="font-semibold text-slate-900">Camera not working?</h3>
          <p>Allow camera permission for this site in your browser settings, make sure no other app is using the camera, then reload the page. Good light and holding the QR code steady in the frame help it scan.</p>
        </section>
        <section>
          <h3 className="font-semibold text-slate-900">Offline mode</h3>
          <p>Without a connection, scans queue safely on this device — the header shows Offline with the pending count. Queued attendees are not admitted until the scan syncs and the server confirms, which happens automatically when connection returns.</p>
        </section>
        <section>
          <h3 className="font-semibold text-slate-900">Manual entry</h3>
          <p>If a QR code will not scan, type the ticket code (for example TCK-1234) into the manual entry box. It follows the same validation and offline queue as the camera.</p>
        </section>
        <p>
          Still stuck?{' '}
          <Link to="/help" className="inline-flex min-h-[44px] items-center font-semibold text-indigo-600 underline" onClick={onClose}>Contact support</Link>
        </p>
      </div>
      <button type="button" onClick={onClose} className="mt-6 min-h-[44px] w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
        Back to check-in
      </button>
    </div>
  </div>
);

/**
 * Header for venue/check-in routes. The global site header is
 * suppressed on /venue and /check-in, which left door staff in a dead
 * end with no home link and no way to sign out on a shared device.
 */
const VenueDeskHeader = ({ eventId = null }) => {
  const { user, logout } = useAuthContext() || {};
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const [showHelp, setShowHelp] = useState(false);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await logout?.();
    } finally {
      navigate('/login', { replace: true });
    }
  };

  const linkClass = ({ isActive }) =>
    `inline-flex min-h-[44px] items-center px-3 py-1.5 rounded-lg text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
      isActive ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
    }`;

  return (
    <header className="flex flex-wrap items-center gap-2 mb-6 pb-4 border-b border-slate-200">
      <Link to="/" className="mr-2 inline-flex min-h-[44px] items-center font-extrabold text-slate-900">
        EventIQ
      </Link>
      <nav aria-label="Venue" className="flex flex-wrap items-center gap-1">
        <NavLink to="/" end className={linkClass}>Home</NavLink>
        <NavLink to="/venue/events" className={linkClass}>Venue events</NavLink>
        <NavLink
          to={eventId ? `/check-in?eventId=${eventId}` : '/check-in'}
          className={linkClass}
        >
          Check-in
        </NavLink>
        <NavLink to="/venue/dashboard" className={linkClass}>Venue dashboard</NavLink>
      </nav>
      <div className="ml-auto flex flex-wrap items-center gap-3">
        <SyncStatusPill />
        <button
          type="button"
          onClick={() => setShowHelp(true)}
          className="min-h-[44px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Help
        </button>
        {user?.name && (
          <span className="text-sm text-slate-500 hidden sm:inline">{user.name}</span>
        )}
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          className="min-h-[44px] px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
      {showHelp && <CheckInHelpModal onClose={() => setShowHelp(false)} />}
    </header>
  );
};

export default VenueDeskHeader;
