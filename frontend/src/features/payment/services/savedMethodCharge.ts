import { api } from '../../../lib/api';
import type {
  PaymentMethod,
  SavedMethodChargeResponse,
  SubmitChargeActionRequest,
} from '../types/payment';

/** GET /user/payment-methods — PaymentMethodResource collection ({data: [...]}). */
export async function listPaymentMethods(): Promise<PaymentMethod[]> {
  const res = await api.get('/user/payment-methods');
  return Array.isArray(res.data?.data) ? (res.data.data as PaymentMethod[]) : [];
}

/**
 * Only methods the backend marks chargeable (reusable + active + not
 * expired, with a gateway token) may be offered for one-click charging.
 * Everything else is display-only (e.g. manually added legacy rows).
 */
export function isChargeableMethod(method: PaymentMethod): boolean {
  return method.chargeable === true && !method.isExpired;
}

export function chargeableMethods(methods: PaymentMethod[]): PaymentMethod[] {
  return methods.filter(isChargeableMethod);
}

/**
 * Complete a saved-method charge paused for customer action
 * (OTP/PIN/phone/birthday, or a Flutterwave pending poll).
 * The value is forwarded to the gateway server-side and never stored.
 */
export async function submitChargeAction(
  paymentId: string,
  request: SubmitChargeActionRequest,
): Promise<SavedMethodChargeResponse> {
  const res = await api.post(
    `/user/payment-methods/charges/${encodeURIComponent(paymentId)}/submit-action`,
    request,
  );
  return res.data as SavedMethodChargeResponse;
}

/**
 * A failed saved-method charge returns HTTP 402 with the same body shape
 * as a success, so axios throws — recover the charge payload from the
 * error instead of treating it as a transport failure.
 */
export function chargeResponseFromError(err: unknown): SavedMethodChargeResponse | null {
  const data = (err as { response?: { data?: unknown } })?.response?.data as
    | Partial<SavedMethodChargeResponse>
    | undefined;
  if (data && typeof data === 'object' && 'charge_status' in data) {
    return data as SavedMethodChargeResponse;
  }
  return null;
}

const PROVIDER_ERROR_MESSAGES: Record<string, string> = {
  card_declined: 'Your card was declined. Please try another payment method.',
  insufficient_funds: 'Insufficient funds. Please try another payment method.',
  expired_card: 'Your card has expired. Please use a different card.',
  incorrect_cvc: 'Incorrect security code. Please check the code on your card and try again.',
  processing_error: 'A processing error occurred. Please try again in a moment.',
  rate_limit: 'Too many payment attempts. Please wait a moment and try again.',
};

/**
 * PRD 312: provider error codes and transport failures map to friendly
 * copy; raw provider/server text never reaches the UI. Backend
 * validation messages (400/422 field errors) are user-written and kept.
 */
export function paymentApiError(err: unknown, fallback: string): string {
  const e = err as {
    code?: string;
    message?: string;
    response?: {
      status?: number;
      data?: {
        message?: string;
        code?: string;
        error_code?: string;
        error?: { code?: string } | string;
        errors?: Record<string, string[]>;
      };
    };
  } | null;
  const status = e?.response?.status;
  const data = e?.response?.data;
  const providerCode = data?.code || data?.error_code
    || (typeof data?.error === 'object' ? data.error?.code : undefined);
  if (providerCode && PROVIDER_ERROR_MESSAGES[providerCode]) {
    return PROVIDER_ERROR_MESSAGES[providerCode];
  }
  if (e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message ?? '')) {
    return 'Request timed out. Please check your connection and try again.';
  }
  if (status === 429) return PROVIDER_ERROR_MESSAGES.rate_limit;
  if (status !== undefined && status >= 500) {
    return 'Payment service temporarily unavailable. Please try again later.';
  }
  if (status === 400 || status === 422) {
    const firstFieldError = data?.errors ? Object.values(data.errors).flat()[0] : null;
    return firstFieldError || data?.message || fallback;
  }
  if (status === 401) return 'Your session expired. Please log in again.';
  if (status === 403) return 'This payment could not be completed. Please contact support.';
  return fallback;
}
