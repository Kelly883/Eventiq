import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { showToast } from '../../../lib/api';
import { useOfflineSync } from '../hooks/useOfflineSync';
import { getDeviceSecret } from '../services/deviceToken';
import { DeviceOfflineToggle } from '../components/DeviceOfflineToggle';
import { OfflineSyncStatus } from '../components/OfflineSyncStatus';
import { OFFLINE_PURGED_EVENT } from '../services/clearOfflineData';

// Registered devices + device token live here too (formerly the
// separate Device Sync settings page, which duplicated this sync UI).
const DeviceLocalizationSyncPage = lazy(
  () => import('../../settings/pages/DeviceLocalizationSyncPage'),
);

/**
 * PRD 213: offline sync settings. The API exposes this device's
 * offline status toggle + sync, but no list of the user's other
 * devices, so this page manages this device only and says so —
 * it does not invent a device list.
 */
const OfflineSyncSettingsPage = () => {
  const { tickets, lastSyncedAt, isSyncing, syncError, cacheError, syncRetryAttempt, sync, clearCached, clearSyncError } = useOfflineSync();
  const [clearing, setClearing] = useState(false);
  const [enabled, setEnabled] = useState(() => Boolean(getDeviceSecret()));
  // Audit #90: purge (toggle off / logout) clears in-memory state.
  useEffect(() => {
    const onPurged = () => setEnabled(false);
    window.addEventListener(OFFLINE_PURGED_EVENT, onPurged);
    return () => window.removeEventListener(OFFLINE_PURGED_EVENT, onPurged);
  }, []);
  const [searchParams] = useSearchParams();
  const handleSync = async () => {
    const ok = await sync();
    if (ok) showToast('Tickets synced successfully', 'Cached tickets are up to date on this device.', 'success');
    return ok;
  };
  // PRD 268: Refresh from Offline Tickets lands here with ?sync=1 and
  // triggers a sync automatically (once, online + enabled only).
  const autoSyncRef = useRef(false);
  useEffect(() => {
    if (autoSyncRef.current || searchParams.get('sync') !== '1') return;
    autoSyncRef.current = true;
    if (enabled && (typeof navigator === 'undefined' || navigator.onLine)) void handleSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, enabled]);
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-bold text-slate-900">Offline Tickets &amp; Devices</h1>
        <p className="mt-1 text-sm text-slate-500">
          Keep your tickets available on this device without a connection.
          Settings here apply to this device only.
        </p>
      </header>
      <div className="flex flex-wrap items-center gap-3">
        <OfflineSyncStatus isSyncing={isSyncing} lastSyncedAt={lastSyncedAt} syncError={syncError} cacheError={cacheError} syncRetryAttempt={syncRetryAttempt} onSync={() => void handleSync()} onDismissError={clearSyncError} />
        <Link to="/offline-tickets" className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50">
          View cached tickets ({tickets.length})
        </Link>
      </div>
      <section aria-label="This device" className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-semibold text-slate-900">This device</h2>
        <div className="mt-3">
          <DeviceOfflineToggle initialEnabled={enabled} lastSyncAt={lastSyncedAt}
            onChange={(next) => { setEnabled(next); if (next) void handleSync(); }} />
        </div>
        {tickets.length > 0 && clearCached && (
          <button type="button" disabled={clearing || isSyncing}
            onClick={async () => {
              if (!window.confirm('Clear cached tickets on this device? You can sync again while online.')) return;
              setClearing(true);
              try { await clearCached(); } finally { setClearing(false); }
            }}
            className="mt-3 inline-flex min-h-[44px] items-center rounded-lg border border-red-300 px-4 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
            {clearing ? 'Clearing…' : 'Clear cached tickets'}
          </button>
        )}
        <p className="mt-3 text-sm text-slate-500">
          {enabled
            ? 'Tickets sync to this device and stay available offline until they expire or you turn this off.'
            : 'Turn this on while online, then sync, to view tickets without a connection.'}
        </p>
      </section>
      <Suspense fallback={<p role="status" className="text-sm text-slate-500">Loading devices…</p>}>
        <DeviceLocalizationSyncPage />
      </Suspense>
    </div>
  );
};
export default OfflineSyncSettingsPage;
