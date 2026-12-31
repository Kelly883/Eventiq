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
import { useEventStore } from '../../../events/store/useEventStore';
import { useDashboardPreferences } from '../../../dashboard/hooks/useDashboardPreferences';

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

  it('resets wishlist + dashboard persisted stores (in-memory and persisted copies)', async () => {
    useEventStore.setState({ wishlistIds: [11, 22], searchQuery: 'lagos' });
    useDashboardPreferences.setState({
      expandedEventId: 99,
      events: [{ id: 99, title: 'Secret event' }] as never,
      filters: { dateRange: '7d', status: 'upcoming', category: 'music', search: 'x' },
      isActivityFeedVisible: false,
      autoRefreshEnabled: false,
    });
    expect(localStorage.getItem('event-discovery-filters')).toContain('11');
    expect(localStorage.getItem('dashboard-ui-preferences')).toContain('99');

    await resetAuthScopedStores();

    expect(useEventStore.getState().wishlistIds).toEqual([]);
    expect(useEventStore.getState().searchQuery).toBe('');
    expect(localStorage.getItem('event-discovery-filters') ?? '').not.toContain('11');
    expect(useDashboardPreferences.getState().expandedEventId).toBeNull();
    expect(useDashboardPreferences.getState().events).toEqual([]);
    expect(useDashboardPreferences.getState().filters).toEqual({
      dateRange: 'all', status: 'all', category: 'all', search: '',
    });
    expect(localStorage.getItem('dashboard-ui-preferences') ?? '').not.toContain('99');
  });

  it('clears the React Query cache so tickets/QR cannot leak to the next user', async () => {
    queryClient.setQueryData(['users', 'me', 'tickets'], [{ qr_code_data: 'QR-SECRET' }]);
    expect(queryClient.getQueryData(['users', 'me', 'tickets'])).toBeDefined();

    await resetAuthScopedStores();

    expect(queryClient.getQueryData(['users', 'me', 'tickets'])).toBeUndefined();
  });
});
