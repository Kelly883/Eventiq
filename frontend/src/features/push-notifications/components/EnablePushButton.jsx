import React, { useState } from 'react';
import { api, showToast } from '../../../lib/api';
import { requestNotificationPermissionAndToken } from '../../../config/firebase';

export const FCM_TOKEN_STORAGE_KEY = 'fcm_token';

function initialState() {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'granted') return 'enabled';
  if (Notification.permission === 'denied') return 'denied';
  return 'default';
}

/**
 * Explicit-gesture push opt-in. Permission is requested ONLY from this
 * button's click handler — never on page load — then the FCM token is
 * registered with the backend so this device can receive pushes.
 */
const EnablePushButton = () => {
  const [state, setState] = useState(initialState);
  const [busy, setBusy] = useState(false);

  const enable = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const token = await requestNotificationPermissionAndToken();
      if (!token) {
        // Denied, unsupported browser, or Firebase not configured.
        setState(
          typeof Notification !== 'undefined' && Notification.permission === 'denied'
            ? 'denied'
            : 'unavailable',
        );
        showToast(
          'Push notifications not enabled',
          'Permission was not granted, or push is not available in this browser.',
          'warning',
        );
        return;
      }
      const previousToken = localStorage.getItem(FCM_TOKEN_STORAGE_KEY);
      await api.post('/device-tokens', {
        token,
        provider: 'fcm',
        device_type: 'web',
        previous_token: previousToken && previousToken !== token ? previousToken : null,
      });
      localStorage.setItem(FCM_TOKEN_STORAGE_KEY, token);
      setState('enabled');
      showToast('Push notifications enabled', 'This device will now receive Eventiq push notifications.', 'success');
    } catch {
      setState('unavailable');
      showToast('Could not enable push notifications', 'Please try again.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (state === 'enabled') {
    return (
      <p className="text-sm text-emerald-700" role="status">
        Push notifications are enabled on this device.
      </p>
    );
  }
  if (state === 'unsupported') {
    return (
      <p className="text-sm text-slate-500" role="status">
        Push notifications are not supported in this browser.
      </p>
    );
  }
  if (state === 'denied') {
    return (
      <p className="text-sm text-slate-500" role="status">
        Push notifications are blocked for Eventiq in your browser settings. Allow
        notifications for this site, then reload this page.
      </p>
    );
  }

  return (
    <div>
      <button
        type="button"
        onClick={enable}
        disabled={busy}
        className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
      >
        {busy ? 'Enabling…' : 'Enable push notifications'}
      </button>
      {state === 'unavailable' && (
        <p className="mt-2 text-sm text-slate-500" role="status">
          Push could not be enabled just now. You can try again.
        </p>
      )}
    </div>
  );
};

export default EnablePushButton;
