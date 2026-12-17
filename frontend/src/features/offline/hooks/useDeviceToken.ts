import { useState, useEffect, useCallback } from 'react';
import type { DeviceToken } from '../types';
import {
  forceNewDeviceToken,
  getDeviceSecret,
  getDeviceToken,
  restoreDeviceToken,
} from '../services/deviceToken';
import { registerOfflineDevice } from '../services/offlineSyncClient';

export function useDeviceToken() {
  const [token, setToken] = useState<string | null>(null);
  const [device, setDevice] = useState<DeviceToken | null>(null);
  const [hasSecret, setHasSecret] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      const restored = await restoreDeviceToken();
      if (cancelled) return;
      setToken(restored ?? getDeviceToken());
      setHasSecret(Boolean(getDeviceSecret()));
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const regenerate = useCallback(() => {
    if (typeof window === 'undefined') return null;
    const newToken = forceNewDeviceToken();
    setToken(newToken);
    setHasSecret(false);
    setDevice(null);
    return newToken;
  }, []);

  /** Register for offline sync; stores the one-time device secret. */
  const register = useCallback(async () => {
    const registered = await registerOfflineDevice();
    setDevice(registered);
    setHasSecret(Boolean(getDeviceSecret()));
    return registered;
  }, []);

  return { token, device, hasSecret, loading, regenerate, register };
}
