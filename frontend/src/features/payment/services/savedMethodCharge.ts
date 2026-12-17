import { api } from '../../../lib/api';
import type {
  SavedMethodChargeResponse,
  SubmitChargeActionRequest,
} from '../types/payment';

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
