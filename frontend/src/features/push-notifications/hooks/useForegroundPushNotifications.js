import { useEffect } from 'react';
import { useAuthContext } from '../../auth/context/AuthContext';
import { onForegroundMessage } from '../../../config/firebase';
import { showToast } from '../../../lib/api';
import { notifyNotificationsChanged } from '../../notifications/notificationsApi';

/**
 * Foreground push handler: when a push arrives while the app is open,
 * surface it as a toast and refresh the unread badge immediately.
 * Background delivery is handled by the generated service worker.
 * Only subscribes when permission was already granted — this hook
 * never requests permission (that is EnablePushButton's click only).
 */
export function useForegroundPushNotifications() {
  const { user } = useAuthContext() || {};

  useEffect(() => {
    if (!user) return undefined;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      return undefined;
    }
    let unsubscribe = () => {};
    let cancelled = false;
    onForegroundMessage((payload) => {
      const title = payload?.notification?.title || payload?.data?.title || 'Eventiq';
      const body = payload?.notification?.body || payload?.data?.body || '';
      showToast(title, body, 'info');
      notifyNotificationsChanged();
    })
      .then((fn) => {
        if (cancelled) fn();
        else unsubscribe = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [user]);
}
