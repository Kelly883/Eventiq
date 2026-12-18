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

export function paymentApiError(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: { message?: string; errors?: Record<string, string[]> } } })
    ?.response?.data;
  const firstFieldError = data?.errors ? Object.values(data.errors).flat()[0] : null;
  return firstFieldError || data?.message || fallback;
}
