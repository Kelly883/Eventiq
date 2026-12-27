import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
  showToast: vi.fn(),
}));

import {
  usePaymentMethodsStore,
  useOrganizerPayoutStore,
  selectGatewayConnectStatus,
} from '../paymentStores';

const METHODS = [
  { id: 1, brand: 'Visa', lastFour: '4242', gateway: 'paystack', isDefault: true },
  { id: 2, brand: 'Mastercard', lastFour: '5555', gateway: 'flutterwave', isDefault: false },
];

describe('step 243 payment stores', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiDelete.mockReset();
    usePaymentMethodsStore.getState().resetStore();
    useOrganizerPayoutStore.getState().resetStore();
  });

  it('payment methods: fetch populates list + default id, loading clears', async () => {
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    await usePaymentMethodsStore.getState().fetchList();
    const state = usePaymentMethodsStore.getState();
    expect(apiGet).toHaveBeenCalledWith('/user/payment-methods');
    expect(state.methods).toHaveLength(2);
    expect(state.defaultMethodId).toBe(1);
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
  });

  it('payment methods: set-default posts (not PATCH) and refreshes', async () => {
    apiGet.mockResolvedValueOnce({ data: { data: METHODS } }).mockResolvedValueOnce({
      data: { data: [{ ...METHODS[0], isDefault: false }, { ...METHODS[1], isDefault: true }] },
    });
    apiPost.mockResolvedValue({ data: {} });
    await usePaymentMethodsStore.getState().fetchList();
    await usePaymentMethodsStore.getState().setDefaultMethod(2);
    expect(apiPost).toHaveBeenCalledWith('/user/payment-methods/2/set-default');
    const state = usePaymentMethodsStore.getState();
    expect(state.defaultMethodId).toBe(2);
    expect(state.busyId).toBeNull();
  });

  it('payment methods: failed remove leaves the list untouched', async () => {
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    await usePaymentMethodsStore.getState().fetchList();
    apiDelete.mockRejectedValue({ response: { data: { message: 'Cannot remove' } } });
    await expect(usePaymentMethodsStore.getState().removeMethod(2)).rejects.toBeTruthy();
    const state = usePaymentMethodsStore.getState();
    expect(state.methods.map((m) => m.id)).toEqual([1, 2]);
    expect(state.busyId).toBeNull();
  });

  it('payment methods: remove deletes and refreshes; add posts and refreshes', async () => {
    apiGet.mockResolvedValueOnce({ data: { data: METHODS } })
      .mockResolvedValueOnce({ data: { data: [METHODS[0]] } })
      .mockResolvedValueOnce({ data: { data: METHODS } });
    apiDelete.mockResolvedValue({ data: {} });
    await usePaymentMethodsStore.getState().fetchList();
    await usePaymentMethodsStore.getState().removeMethod(2);
    expect(apiDelete).toHaveBeenCalledWith('/user/payment-methods/2');
    expect(usePaymentMethodsStore.getState().methods).toHaveLength(1);

    apiPost.mockResolvedValue({ data: { data: { id: 3, reusable: false } } });
    const added = await usePaymentMethodsStore.getState().addMethod({
      gateway: 'paystack',
      gateway_payment_method_id: 'display-only',
    });
    expect(apiPost).toHaveBeenCalledWith('/user/payment-methods', {
      gateway: 'paystack',
      gateway_payment_method_id: 'display-only',
    });
    expect(added.id).toBe(3);
    expect(usePaymentMethodsStore.getState().methods).toHaveLength(2);
  });

  it('payment methods: load failure sets error and rethrows', async () => {
    apiGet.mockRejectedValue({ response: { data: { message: 'Methods unavailable' } } });
    await expect(usePaymentMethodsStore.getState().fetchList()).rejects.toBeTruthy();
    const state = usePaymentMethodsStore.getState();
    expect(state.error).toBe('Methods unavailable');
    expect(state.isLoading).toBe(false);
  });

  it('organizer: settings + payout methods load independently', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('payment-settings')
        ? Promise.reject({ response: { status: 403, data: {} } })
        : Promise.resolve({ data: { data: [{ id: 7, bank_name: 'GTBank' }] } }),
    );
    await expect(useOrganizerPayoutStore.getState().fetchSettings()).rejects.toBeTruthy();
    await useOrganizerPayoutStore.getState().fetchPayoutMethods();
    const state = useOrganizerPayoutStore.getState();
    expect(state.settingsError).toMatch(/organizer access could not be verified/);
    expect(state.settingsLoading).toBe(false);
    expect(state.payoutMethods).toHaveLength(1);
    expect(state.methodsError).toBeNull();
  });

  it('organizer: connect status derives per gateway, defaults not_connected', async () => {
    expect(selectGatewayConnectStatus(null, 'paystack').status).toBe('not_connected');
    apiGet.mockResolvedValue({
      data: {
        paystackConnectStatus: 'not_connected',
        flutterwaveConnectStatus: 'enabled',
        flutterwaveBusinessName: 'Ada Events',
        flutterwaveSubaccountId: 'RS_123',
      },
    });
    await useOrganizerPayoutStore.getState().fetchSettings();
    const state = useOrganizerPayoutStore.getState();
    expect(state.getConnectStatus('paystack').status).toBe('not_connected');
    const flw = state.getConnectStatus('flutterwave');
    expect(flw.status).toBe('enabled');
    expect(flw.businessName).toBe('Ada Events');
    expect(flw.subaccountCode).toBe('RS_123');
  });

  it('organizer: add/verify/delete payout method refresh the list', async () => {
    apiGet.mockResolvedValue({ data: { data: [{ id: 7 }] } });
    apiPost.mockResolvedValue({ data: { id: 8, cooling_off_until: null } });
    const created = await useOrganizerPayoutStore.getState().addPayoutMethod({
      bank_code: '058',
      account_number: '0123456789',
    });
    expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods', {
      bank_code: '058',
      account_number: '0123456789',
    });
    expect(created.id).toBe(8);
    expect(useOrganizerPayoutStore.getState().payoutMethods).toHaveLength(1);

    apiPost.mockResolvedValue({ data: {} });
    await useOrganizerPayoutStore.getState().verifyPayoutMethod(7, 'paystack');
    expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods/7/verify', {
      gateway: 'paystack',
    });
    expect(useOrganizerPayoutStore.getState().busyMethodId).toBeNull();

    apiDelete.mockResolvedValue({ data: {} });
    apiGet.mockResolvedValue({ data: { data: [] } });
    await useOrganizerPayoutStore.getState().deletePayoutMethod(7, 'secret-pw');
    expect(apiDelete).toHaveBeenCalledWith('/organizer/payout-methods/7', {
      data: { current_password: 'secret-pw' },
    });
    expect(useOrganizerPayoutStore.getState().payoutMethods).toEqual([]);
  });
});
