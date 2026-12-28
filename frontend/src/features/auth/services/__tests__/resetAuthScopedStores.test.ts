import { describe, it, expect } from 'vitest';
import { resetAuthScopedStores } from '../resetAuthScopedStores';
import { queryClient } from '../../../../lib/queryClient';
import {
  useApiKeysStore,
  useWebhooksStore,
  useApiLogsStore,
} from '../../../developer/store/developerStores';
import {
  usePaymentMethodsStore,
  useOrganizerPayoutStore,
} from '../../../payment/store/paymentStores';
import {
  useAccessibilityPreferencesStore,
  useLocalizationPreferencesStore,
  useDeviceSyncStore,
} from '../../../accessibility-localization/store/preferencesStores';

describe('resetAuthScopedStores (step 249)', () => {
  it('clears developer/payment/preferences store data so it cannot leak to the next user', async () => {
    useApiKeysStore.setState({
      keys: [{ id: 1, name: 'prod' }] as never,
      newlyCreatedKey: { name: 'prod', rawKey: 'sk-live-secret', key: {} } as never,
      error: 'boom',
    });
    useWebhooksStore.setState({
      webhooks: [{ id: 2, url: 'https://example.com/hook' }] as never,
      newlyCreatedSecret: { name: 'x', rawKey: 'whsec-secret', key: {} } as never,
    });
    useApiLogsStore.setState({ logs: [{ id: 3 }] as never, total: 1 });
    usePaymentMethodsStore.setState({ methods: [{ id: 4, last4: '4242' }] as never });
    useOrganizerPayoutStore.setState({ settings: { bank: 'x' } as never });
    useAccessibilityPreferencesStore.setState({ loaded: true, isDirty: true });
    useLocalizationPreferencesStore.setState({ loaded: true });
    useDeviceSyncStore.setState({ devices: [{ id: 'd1' }] as never });

    await resetAuthScopedStores();

    expect(useApiKeysStore.getState().keys).toEqual([]);
    expect(useApiKeysStore.getState().newlyCreatedKey).toBeNull();
    expect(useApiKeysStore.getState().error).toBeNull();
    expect(useWebhooksStore.getState().webhooks).toEqual([]);
    expect(useWebhooksStore.getState().newlyCreatedSecret).toBeNull();
    expect(useApiLogsStore.getState().logs).toEqual([]);
    expect(usePaymentMethodsStore.getState().methods).toEqual([]);
    expect(useOrganizerPayoutStore.getState().settings).toBeNull();
    expect(useAccessibilityPreferencesStore.getState().loaded).toBe(false);
    expect(useAccessibilityPreferencesStore.getState().isDirty).toBe(false);
    expect(useLocalizationPreferencesStore.getState().loaded).toBe(false);
    expect(useDeviceSyncStore.getState().devices).toEqual([]);
  });

  it('clears the React Query cache so tickets/QR cannot leak to the next user', async () => {
    queryClient.setQueryData(['users', 'me', 'tickets'], [{ qr_code_data: 'QR-SECRET' }]);
    expect(queryClient.getQueryData(['users', 'me', 'tickets'])).toBeDefined();

    await resetAuthScopedStores();

    expect(queryClient.getQueryData(['users', 'me', 'tickets'])).toBeUndefined();
  });
});
