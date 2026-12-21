import React, { useEffect, useState } from 'react';
import { useOfflineSync } from '../../offline/hooks/useOfflineSync';
import { useDeviceToken } from '../../offline/hooks/useDeviceToken';
import { useRotateDeviceToken } from '../../offline/hooks/useRotateDeviceToken';
import { api, showToast } from '../../../lib/api';
import { useLocalizationPreferencesStore } from '../../accessibility-localization/store/preferencesStores';
import DeviceCard from '../../accessibility-localization/components/DeviceCard';
import { useDeviceSyncStore } from '../../accessibility-localization/store/preferencesStores';

const DeviceLocalizationSyncPage = () => {
  const { token: deviceToken, regenerate: regenerateDeviceToken } = useDeviceToken();
  const { isSyncing, syncError, tickets, lastSyncedAt, syncVersion, isStale, sync } = useOfflineSync();
  const { rotate: rotateDeviceToken } = useRotateDeviceToken();
  const [rotating, setRotating] = useState(false);
  // PRD 214: registered devices from the real device-token registry.
  const [registeredDevices, setRegisteredDevices] = useState([]);
  const [devicesError, setDevicesError] = useState('');
  const [deviceBusyId, setDeviceBusyId] = useState(null);
  const language = useLocalizationPreferencesStore((state) => state.preferences.language);

  const loadRegisteredDevices = React.useCallback(async () => {
    try {
      const res = await api.get('/notifications/device-tokens');
      setRegisteredDevices(res.data?.data ?? []);
      setDevicesError('');
    } catch {
      setDevicesError('Could not load registered devices.');
    }
  }, []);

  useEffect(() => {
    loadRegisteredDevices();
    // Sync status refreshes every 30 seconds (PRD 214).
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadRegisteredDevices();
    }, 30000);
    return () => clearInterval(timer);
  }, [loadRegisteredDevices]);

  const deviceSyncBadge = (device) => {
    if (!device.last_sync_at) {
      return { label: 'Pending sync', classes: 'bg-amber-100 text-amber-800 border-amber-200' };
    }
    const ageMs = Date.now() - new Date(device.last_sync_at).getTime();
    if (device.error_count > 0) {
      return { label: 'Sync errors', classes: 'bg-red-100 text-red-800 border-red-200' };
    }
    if (ageMs > 24 * 60 * 60 * 1000) {
      return { label: 'Stale', classes: 'bg-amber-100 text-amber-800 border-amber-200' };
    }
    return { label: 'Synced', classes: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
  };

  const removeDevice = async (device) => {
    if (!window.confirm(`Remove ${device.device_name || 'this device'}? It will stop receiving push notifications and offline sync.`)) return;
    setDeviceBusyId(device.id);
    try {
      await api.delete(`/notifications/device-tokens/${device.id}`);
      showToast('Device removed', '', 'success');
      await loadRegisteredDevices();
    } catch {
      showToast('Could not remove device', '', 'warning');
    } finally {
      setDeviceBusyId(null);
    }
  };

  const editDevice = async (device) => {
    const name = window.prompt('Device name', device.device_name || '');
    if (name === null) return;
    setDeviceBusyId(device.id);
    try {
      await api.patch(`/notifications/device-tokens/${device.id}`, { device_name: name.trim() || null });
      showToast('Device updated', '', 'success');
      await loadRegisteredDevices();
    } catch {
      showToast('Could not update device', '', 'warning');
    } finally {
      setDeviceBusyId(null);
    }
  };

  // Apply this device's language to every registered device.
  const applyToAllDevices = async () => {
    if (!registeredDevices.length) return;
    setDeviceBusyId('all');
    try {
      for (const device of registeredDevices) {
        await api.patch(`/notifications/device-tokens/${device.id}`, { locale: language });
      }
      showToast('Applied to all devices', `Language (${language}) applied to ${registeredDevices.length} device(s).`, 'success');
      await loadRegisteredDevices();
    } catch {
      showToast('Could not apply to all devices', '', 'warning');
    } finally {
      setDeviceBusyId(null);
    }
  };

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
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        <div className="min-w-0">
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

      <section aria-label="Registered devices" className="bg-white border border-slate-200 rounded-xl shadow-sm p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-bold text-slate-900">Registered devices</h3>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={syncNow} disabled={loading}
              className="min-h-[44px] rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 sm:min-h-0">
              Sync All to This Device
            </button>
            <button type="button" onClick={applyToAllDevices}
              disabled={!registeredDevices.length || deviceBusyId === 'all'}
              className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:min-h-0">
              Apply to All Devices
            </button>
          </div>
        </div>
        {devicesError && (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {devicesError}{' '}
            <button type="button" onClick={loadRegisteredDevices} className="font-semibold underline">Retry</button>
          </p>
        )}
        {!devicesError && registeredDevices.length === 0 && (
          <p className="mt-2 text-sm text-slate-500">
            No devices registered yet. Devices register when push notifications or offline sync are enabled on them.
          </p>
        )}
        <ul className="mt-2 divide-y divide-slate-100">
          {registeredDevices.map((device) => {
            const badge = deviceSyncBadge(device);
            return (
              <li key={device.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="text-sm">
                  <p className="font-semibold text-slate-900">
                    {device.device_name || device.model || 'Unnamed device'}
                    <span className={`ml-2 inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${badge.classes}`}>
                      {badge.label}
                    </span>
                  </p>
                  <p className="text-slate-500">
                    {[device.device_type, device.provider, device.locale, device.timezone].filter(Boolean).join(' · ')}
                    {device.last_sync_at
                      ? ` · last synced ${new Date(device.last_sync_at).toLocaleString()}`
                      : ' · will sync when the device is next online'}
                    {device.offline_enabled ? ' · offline enabled' : ''}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={deviceBusyId === device.id}
                    onClick={() => editDevice(device)}
                    className="min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 sm:min-h-0">
                    Edit
                  </button>
                  <button type="button" disabled={deviceBusyId === device.id}
                    onClick={() => removeDevice(device)}
                    className="min-h-[44px] rounded-lg border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 sm:min-h-0">
                    Remove
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 space-y-2 text-sm text-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="font-semibold">Device token</span>
          {/* Never render the full token: it is a credential. The last
              4 characters are enough to tell devices apart. */}
          <span className="font-mono text-xs text-slate-500">
            {deviceToken ? `••••••••${String(deviceToken).slice(-4)}` : '—'}
          </span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="font-semibold">Last synced</span>
          <span>{storeLastSyncedAt ? new Date(storeLastSyncedAt).toLocaleString() : 'Never'}</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <span className="font-semibold">Sync version</span>
          <span>{storeSyncVersion}</span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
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
