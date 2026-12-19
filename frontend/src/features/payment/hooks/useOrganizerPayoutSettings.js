import { api } from '../../../lib/api';

// Organizer gateway settings + payout bank accounts.
// Backend: GET /organizer/payment-settings;
// GET|POST /organizer/payout-methods,
// POST /organizer/payout-methods/{id}/verify,
// DELETE /organizer/payout-methods/{id}.
// POST body (StoreOrganizerPayoutMethodRequest): bank_code (required),
// bank_name?, account_number (10-digit NUBAN), account_name?,
// is_default?, current_password? (required by the controller when an
// existing payout destination is being changed), gateway?
// (paystack|flutterwave, used for holder-name resolution).
// Responses expose account_number_last4 only — never the full number.
export function useOrganizerPayoutSettings() {
  const fetchSettings = async () => {
    const response = await api.get('/organizer/payment-settings');
    return response.data;
  };

  const fetchPayoutMethods = async () => {
    const response = await api.get('/organizer/payout-methods');
    return response.data?.data ?? [];
  };

  const addPayoutMethod = async (payload) => {
    const response = await api.post('/organizer/payout-methods', payload);
    return response.data;
  };

  const verifyPayoutMethod = async (id, gateway) => {
    const response = await api.post(
      `/organizer/payout-methods/${id}/verify`,
      gateway ? { gateway } : {},
    );
    return response.data;
  };

  const deletePayoutMethod = async (id) => {
    await api.delete(`/organizer/payout-methods/${id}`);
  };

  return {
    fetchSettings,
    fetchPayoutMethods,
    addPayoutMethod,
    verifyPayoutMethod,
    deletePayoutMethod,
  };
}
