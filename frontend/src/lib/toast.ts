import { showToast } from './api';

/**
 * Small toast helper backed by the app's mounted ToastContainer
 * (see features/notifications/components/ToastContainer.jsx, which listens
 * via addToastListener in lib/api). Call sites import { toast } from
 * '@/lib/toast' and use toast.success(...) / toast.error(...).
 */
export const toast = {
  success: (message: string) => showToast(message, '', 'success'),
  error: (message: string) => showToast(message, '', 'error'),
  info: (message: string) => showToast(message, '', 'info'),
};

export default toast;
