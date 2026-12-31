/**
 * PRD 249: reset every auth-scoped Zustand store when a session ends
 * (logout, expiry, cross-tab sign-out) so the next user on a shared
 * browser never inherits the previous user's data — API keys/webhooks/
 * logs (step 242), payment methods/payout settings (241) and
 * accessibility/localization/device-sync preferences (243).
 *
 * Dynamic imports keep these stores (and their API services) out of the
 * auth bundle path, mirroring clearOfflineDataSafe in AuthContext.
 * Never throws: a failed reset must not block logout/redirect.
 */
export async function resetAuthScopedStores(): Promise<void> {
  const resets = [
    // React Query cache: auth-scoped keys carry no user identity, so
    // without this the next user on a shared browser sees the
    // previous user's dashboard/tickets (incl. QR) from cache.
    import('../../../lib/queryClient').then((m) => {
      m.queryClient.clear();
    }),
    import('../../developer/store/developerStores').then((m) => {
      m.useApiKeysStore.getState().resetStore();
      m.useWebhooksStore.getState().resetStore();
      m.useApiLogsStore.getState().resetStore();
    }),
    import('../../payment/store/paymentStores').then((m) => {
      m.usePaymentMethodsStore.getState().resetStore();
      m.useOrganizerPayoutStore.getState().resetStore();
    }),
    import('../../roles/store/rolesStores').then((m) => {
      m.resetRolesStores();
    }),
    import('../../admin/hooks/useAdminDashboard').then((m) => {
      m.clearAdminDashboardCache();
    }),
    import('../../accessibility-localization/store/preferencesStores').then((m) => {
      m.useAccessibilityPreferencesStore.getState().resetStore();
      m.useLocalizationPreferencesStore.getState().resetStore();
      m.useDeviceSyncStore.getState().resetStore();
    }),
    // Persisted wishlist/discovery store: clearing only the
    // localStorage key (clearOfflineData) left the in-memory copy
    // alive to re-persist the previous user's wishlist hearts.
    import('../../events/store/useEventStore').then((m) => {
      m.useEventStore.getState().resetStore();
    }),
    // Persisted dashboard UI store: expanded event/filters/events
    // are the previous user's, in memory and in localStorage.
    import('../../dashboard/hooks/useDashboardPreferences').then((m) => {
      m.useDashboardPreferences.getState().resetStore();
    }),
  ];
  await Promise.allSettled(resets);
}

export default resetAuthScopedStores;
