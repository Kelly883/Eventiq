import { showToastWithAction } from '../../lib/api';
import { announceToScreenReader } from '../../lib/userPreferences';

/**
 * PRD 270: the payment-method-added toast producer. Fired only on a
 * real capture signal (order.payment_method_saved from the backend,
 * or arriving at Payment Methods with a just-added ?highlight= id) —
 * never on consent alone, since capture is best-effort server-side.
 * The action navigates to the saved methods list, highlighting the
 * new card when its id is known.
 */
export function showPaymentMethodAddedToast(navigate, methodId = null) {
  const target = methodId
    ? `/settings/payment-methods?highlight=${encodeURIComponent(methodId)}`
    : '/settings/payment-methods';
  showToastWithAction(
    'Payment method added',
    'Your card was saved for faster checkout.',
    'success',
    'View Payment Methods',
    () => navigate(target),
  );
  announceToScreenReader('Payment method added. View Payment Methods to manage it.');
  return target;
}

/**
 * Once-per-order guard so polling/refreshing the confirmation page
 * does not re-toast. Returns true when this call should toast.
 */
export function claimPaymentMethodToast(orderId, methodId = null) {
  if (!orderId && !methodId) return false;
  try {
    const keys = [
      orderId ? `eventiq-payment-method-toast:order:${orderId}` : null,
      methodId ? `eventiq-payment-method-toast:method:${methodId}` : null,
    ].filter(Boolean);
    if (keys.some((key) => sessionStorage.getItem(key))) return false;
    keys.forEach((key) => sessionStorage.setItem(key, '1'));
    return true;
  } catch {
    return true;
  }
}
