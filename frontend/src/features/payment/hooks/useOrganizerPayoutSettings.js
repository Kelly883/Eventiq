import { useOrganizerPayoutStore } from '../store/paymentStores';

// Organizer gateway settings + payout bank accounts.
// PRD 243: state lives in useOrganizerPayoutStore; this hook remains
// as a thin compatibility wrapper for existing callers.
// Backend: GET /organizer/payment-settings;
// GET|POST /organizer/payout-methods,
// POST /organizer/payout-methods/{id}/verify,
// DELETE /organizer/payout-methods/{id}.
// Responses expose account_number_last4 only — never the full number.
export function useOrganizerPayoutSettings() {
  const store = useOrganizerPayoutStore.getState();
  return {
    fetchSettings: async () => {
      await store.fetchSettings();
      return useOrganizerPayoutStore.getState().settings;
    },
    fetchPayoutMethods: async () => {
      await store.fetchPayoutMethods();
      return useOrganizerPayoutStore.getState().payoutMethods;
    },
    addPayoutMethod: store.addPayoutMethod,
    verifyPayoutMethod: store.verifyPayoutMethod,
    deletePayoutMethod: store.deletePayoutMethod,
  };
}
