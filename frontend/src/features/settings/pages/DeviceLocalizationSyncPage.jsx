import React, { useState } from 'react';
import { useOfflineSync } from '../../offline/hooks/useOfflineSync';
import { useDeviceToken } from '../../offline/hooks/useDeviceToken';
import { useRotateDeviceToken } from '../../offline/hooks/useRotateDeviceToken';
import { showToast } from '../../../lib/api';
import DeviceCard from '../../accessibility-localization/components/DeviceCard';

const DeviceLocalizationSyncPage = () => {
  const { token: deviceToken, regenerate: regenerateDeviceToken } = useDeviceToken();
  const { isSyncing: loading, syncError: error, tickets, lastSyncedAt, syncVersion, isStale, sync } = useOfflineSync();
  const { rotate: rotateDeviceToken } = useRotateDeviceToken();
  const [rotating, setRotating] = useState(false);

  const handleRotate = async () => {
    setRotating(true);
    try {
      await rotateDeviceToken();
      await regenerateDeviceToken();
      showToast('Device token rotated', '', 'success');
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to rotate device token';
      showToast(message, '', 'warning');
    } finally {
      setRotating(false);
    }
  };

  const syncStatus = error ? 'error' : loading || isStale || !lastSyncedAt ? 'pending' : 'synced';
  let cachedA11y = null;
  try { cachedA11y = JSON.parse(localStorage.getItem('eventiq-accessibility-preferences') || 'null'); } catch { cachedA11y = null; }
  const deviceType = /Mobi|Android|iPhone/.test(navigator.userAgent) ? 'phone'
    : /iPad|Tablet/.test(navigator.userAgent) ? 'tablet' : 'desktop';

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Device Sync</h2>
          <p className="text-sm text-slate-500">Keep your tickets available offline on this device.</p>
        </div>
        <button
          type="button"
          onClick={() => sync()}
          disabled={loading}
          className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
        >
          {loading ? 'Syncing...' : 'Sync Now'}
        </button>
      </div>

      <DeviceCard
        device={{
          name: 'This device',
          type: deviceType,
          language: document.documentElement.lang || navigator.language,
          accessibility: cachedA11y ?? undefined,
          lastSyncTime: lastSyncedAt,
          syncStatus,
          syncMessage: error || (isStale ? 'Cached tickets are stale' : undefined),
        }}
      />

      <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 space-y-2 text-sm text-slate-700">
        <div className="flex items-center justify-between">
          <span className="font-semibold">Device token</span>
          {/* Never render the full token: it is a credential. The last
              4 characters are enough to tell devices apart. */}
          <span className="font-mono text-xs text-slate-500">
            {deviceToken ? `••••••••${String(deviceToken).slice(-4)}` : '—'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="font-semibold">Last synced</span>
          <span>{lastSyncedAt ? new Date(lastSyncedAt).toLocaleString() : 'Never'}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="font-semibold">Sync version</span>
          <span>{syncVersion}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="font-semibold">Cached tickets</span>
          <span>{tickets.length}</span>
        </div>
      </div>

      <div>
        <button
          type="button"
          onClick={handleRotate}
          disabled={rotating}
          className="px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {rotating ? 'Rotating...' : 'Rotate Device Token'}
        </button>
        <p className="mt-2 text-xs text-slate-500">Rotation invalidates the current token server-side and generates a new local token.</p>
      </div>

      {error && <div className="p-4 rounded-md bg-red-50 text-red-800 text-sm">{error}</div>}
      {isStale && (
        <div className="p-4 rounded-md bg-amber-50 text-amber-800 text-sm">
          Cached tickets are stale — sync again before relying on them at the door.
        </div>
      )}

      <div className="text-xs text-slate-500">
        Tickets are fetched from <code>/api/offline-sync/tickets</code> and stored in IndexedDB for offline access.
      </div>
    </div>
  );
};

export default DeviceLocalizationSyncPage;
