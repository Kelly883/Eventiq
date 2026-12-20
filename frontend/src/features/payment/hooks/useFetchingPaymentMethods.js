import { usePaymentMethodsStore } from '../store/paymentStores';

// PRD 243: state lives in usePaymentMethodsStore; this hook remains
// as a thin compatibility wrapper for existing callers.
export function useFetchingPaymentMethods() {
  const store = usePaymentMethodsStore.getState();
  return {
    fetchPaymentMethods: async () => {
      await store.fetchList();
      return usePaymentMethodsStore.getState().methods;
    },
    setDefaultPaymentMethod: store.setDefaultMethod,
  };
}
