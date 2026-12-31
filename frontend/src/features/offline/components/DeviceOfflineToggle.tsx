import React, { useState } from 'react';
import { api } from '../../../lib/api';
import { getDeviceToken, storeDeviceSecret } from '../services/deviceToken';
import { registerOfflineDevice } from '../services/offlineSyncClient';
import { clearOfflineTicketData } from '../services/clearOfflineData';
import { relativeTime } from './relativeTime';

export interface DeviceOfflineToggleProps {
  token?: string;
  initialEnabled?: boolean;
  offlineEnabled?: boolean;
  lastSyncAt?: string | null;
  onChange?: (enabled: boolean) => void;
}
/**
 * Offline-mode switch for this device. PATCHes
 * /notifications/device-tokens/:token/offline-status; spinner while
 * in flight; reverts + friendly error on failure. Enabling a device
 * the server doesn't know yet registers it (which enables offline).
 */
export const DeviceOfflineToggle: React.FC<DeviceOfflineToggleProps> = ({
  token, initialEnabled = false, offlineEnabled, lastSyncAt, onChange,
}) => {
  const [enabled, setEnabled] = useState(offlineEnabled ?? initialEnabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const synced = relativeTime(lastSyncAt);

  const toggle = async () => {
    if (busy) return;
    const next = !enabled;
    setEnabled(next);
    setBusy(true);
    setError(null);
    try {
      const deviceToken = token ?? getDeviceToken();
      try {
        const response = await api.patch(
          `/notifications/device-tokens/${encodeURIComponent(deviceToken)}/offline-status`,
          { offline_enabled: next },
        );
        const secret = response?.data?.deviceSecret;
        // Finding #90: only store a secret when enabling; a secret
        // returned on disable must not keep offline access alive.
        if (next && secret) storeDeviceSecret(secret);
      } catch (err) {
        const status = (err as { response?: { status?: number } })?.response?.status;
        if (next && status === 404) {
          await registerOfflineDevice();
        } else if (!next && status === 404) {
          // Server doesn't know this device: offline is already off
          // server-side; still purge the local cache below.
        } else throw err;
      }
      if (!next) {
        // Finding #90: turning offline mode off revokes it on this
        // device — purge cached tickets/check-ins, the device
        // secret/token and the encryption key.
        await clearOfflineTicketData();
      }
      onChange?.(next);
    } catch {
      setEnabled(!next);
      setError('Could not update offline mode for this device. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" role="switch" aria-checked={enabled} aria-busy={busy} disabled={busy}
        aria-label="Offline mode for this device" onClick={toggle}
        className={`relative inline-flex h-11 w-[68px] shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${enabled ? 'bg-emerald-600' : 'bg-slate-300'}`}>
        <span aria-hidden className={`inline-block h-9 w-9 transform rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-8' : 'translate-x-1'}`} />
        {busy && <span aria-hidden className="absolute inset-0 flex items-center justify-center">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-white border-t-transparent" /></span>}
      </button>
      <span className="text-sm">
        <span className="font-medium text-slate-900">Offline tickets {enabled ? 'on' : 'off'}</span>
        <span className="block text-slate-500">
          {busy ? 'Updating…' : synced ? `Last synced ${synced}` : 'Not synced yet on this device'}
        </span>
      </span>
      {error && <p className="w-full text-sm text-red-600" role="alert">{error}</p>}
    </div>);
};
export default DeviceOfflineToggle;
