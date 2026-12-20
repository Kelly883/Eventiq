import React, { useEffect, useState } from 'react';
import { useOfflineSync } from '../../offline/hooks/useOfflineSync';
import { useDeviceToken } from '../../offline/hooks/useDeviceToken';
import { useRotateDeviceToken } from '../../offline/hooks/useRotateDeviceToken';
import { showToast } from '../../../lib/api';
import DeviceCard from '../../accessibility-localization/components/DeviceCard';
import { useDeviceSyncStore } from '../../accessibility-localization/store/preferencesStores';

const DeviceLocalizationSyncPage = () => {
  const { token: deviceToken, regenerate: regenerateDeviceToken } = useDeviceToken();
  const { isSyncing, syncError, tickets, lastSyncedAt, syncVersion, isStale, sync } = useOfflineSync();
  const { rotate: rotateDeviceToken } = useRotateDeviceToken();
  const [rotating, setRotating] = useState(false);

  // PRD 241: device state lives in the device sync store. There is no
  // multi-device endpoint; the store wraps this device's real offline
  // ticket sync (the hook owns IndexedDB paging) — the page registers
  // the genuine sync function and mirrors its snapshot into the store.
  const devices = useDeviceSyncStore((state) => state.devices);
  const loading = useDeviceSyncStore((state) => state.isSyncing);
  const error = useDeviceSyncStore((state) => state.error);
  const ticketsCount = useDeviceSyncStore((state) => state.ticketsCount);
  const storeLastSyncedAt = useDeviceSyncStore((state) => state.lastSyncedAt);
  const storeSyncVersion = useDeviceSyncStore((state) => state.syncVersion);
  const storeIsStale = useDeviceSyncStore((state) => state.isStale);
  const loadDevices = useDeviceSyncStore((state) => state.loadDevices);
  const setSyncSnapshot = useDeviceSyncStore((state) => state.setSyncSnapshot);
  const registerSyncHandler = useDeviceSyncStore((state) => state.registerSyncHandler);
  const syncAllDevices = useDeviceSyncStore((state) => state.syncAllDevices);

  useEffect(() => {
    registerSyncHandler(sync);
    loadDevices();
    return () => registerSyncHandler(null);
  }, [sync, registerSyncHandler, loadDevices]);

  useEffect(() => {
    setSyncSnapshot({
      isSyncing,
      syncError,
      ticketsCount: tickets.length,
      lastSyncedAt,
      syncVersion,
      isStale,
    });
  }, [isSyncing, syncError, tickets.length, lastSyncedAt, syncVersion, isStale, setSyncSnapshot]);

  const syncNow = async () => {
    const ok = await syncAllDevices();
    if (ok) showToast('Device synced successfully', 'Tickets and preferences are up to date on this device.', 'success');
  };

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

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Device Sync</h2>
          <p className="text-sm text-slate-500">Keep your tickets available offline on this device.</p>
        </div>
        <button
          type="button"
          onClick={syncNow}
          disabled={loading}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
        >
          {loading ? 'Syncing...' : 'Sync Now'}
        </button>
      </div>

      {devices.map((device) => (
        <DeviceCard key={device.id} device={device} />
      ))}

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
          <span>{storeLastSyncedAt ? new Date(storeLastSyncedAt).toLocaleString() : 'Never'}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="font-semibold">Sync version</span>
          <span>{storeSyncVersion}</span>
        </div>
        <div className="flex items-center justify-between">
          <span className="font-semibold">Cached tickets</span>
          <span>{ticketsCount}</span>
        </div>
      </div>

      <div>
        <button
          type="button"
          onClick={handleRotate}
          disabled={rotating}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {rotating ? 'Rotating...' : 'Rotate Device Token'}
        </button>
        <p className="mt-2 text-xs text-slate-500">Rotation invalidates the current token server-side and generates a new local token.</p>
      </div>

      {error && <div className="p-4 rounded-md bg-red-50 text-red-800 text-sm" role="alert">{error} <button type="button" className="ml-2 min-h-[44px] underline" onClick={syncNow}>Retry sync</button></div>}
      {storeIsStale && (
        <div className="p-4 rounded-md bg-amber-50 text-amber-800 text-sm" role="status">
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
