import { requestNotificationPermissionAndToken } from '../../../config/firebase';

export function getNotificationPermission() {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}
/** Must be called from a user gesture. Returns FCM token or null. */
export async function requestNotificationPermission() {
  return requestNotificationPermissionAndToken();
}
