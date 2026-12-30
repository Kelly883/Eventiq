import { describe, it, expect } from 'vitest';
import appSource from '../App.jsx?raw';
import adminLayoutSource from '../features/admin/components/AdminLayout.jsx?raw';
import adminSettingsSource from '../features/admin/pages/AdminSettingsPage.jsx?raw';
import attendeeLayoutSource from '../features/dashboard/components/AttendeeLayout.jsx?raw';
import dashboardLayoutSource from '../features/dashboard/components/DashboardLayout.jsx?raw';
import settingsLayoutSource from '../features/settings/components/SettingsLayout.jsx?raw';
import myTicketsLayoutSource from '../features/tickets/components/MyTicketsLayout.jsx?raw';
import organizerPayoutSource from '../features/payouts/pages/OrganizerPayoutDashboardPage.jsx?raw';
import organizerSettingsLayoutSource from '../features/payment/components/OrganizerSettingsLayout.jsx?raw';
import paymentMethodsSource from '../features/payment/pages/PaymentMethodsPage.jsx?raw';
import organizerPaymentSource from '../features/payment/pages/OrganizerPaymentSettingsPage.jsx?raw';
import apiSource from '../lib/api.ts?raw';
import deviceSyncSource from '../features/settings/pages/DeviceLocalizationSyncPage.jsx?raw';

describe('App route guards', () => {
  it('organizer dashboard route has a deniedPage like /organizer/events', () => {
    const line = (appSource as string)
      .split('\n')
      .find((l: string) => l.includes('path="/dashboard/organizer"'));
    expect(line).toBeDefined();
    expect(line).toContain('deniedPage');
    expect(line).toContain('AccessDeniedPage');
  });

  it('admin settings route is a splat so nested template routes match', () => {
    expect(appSource).toContain('<Route path="settings/*" element={<AdminSettingsPage />} />');
    expect(appSource).toContain('path="payouts"');
  });

  it('admin dashboard alias and admin catch-all are inside the guarded admin subtree', () => {
    const src = appSource as string;
    const adminStart = src.indexOf('<Route path="/admin"');
    const alias = src.indexOf('<Route path="dashboard" element={<AdminDashboardPage />} />');
    const catchAll = src.indexOf('<Route path="*" element={<AdminNotFoundPage />} />');
    const globalCatchAll = src.indexOf('<Route path="*" element={<NotFoundPage />} />');
    expect(adminStart).toBeGreaterThan(-1);
    expect(alias).toBeGreaterThan(adminStart);
    expect(catchAll).toBeGreaterThan(alias);
    // Admin catch-all must precede (and nest inside) the global 404 route.
    expect(globalCatchAll).toBeGreaterThan(catchAll);
    expect(src).toContain('requiredRole="admin"');
  });

  // PRD steps 111-120: routing for roles/permissions, organizer profile,
  // events, ticketing, pricing, analytics, dashboard, discovery, calendar,
  // checkout. Source-level guard assertions; behaviour is covered by the
  // feature suites.
  it('steps 111-120 routes exist with their guards', () => {
    const src = appSource as string;
    const expected = [
      'path="roles" element={<AdminRoleManagementPage />}',
      'path="permissions" element={<UserPermissionsPage />}',
      'path="/o/:organizerId"',
      'path="/organizer/:organizerId"',
      'path="/organizer/profile/edit"',
      'path="/organizer/profile/settings"',
      'path="/organizer/events"',
      'path="/organizer/events/create"',
      'path="edit" element={<EventEditPage />}',
      'path="ticketing" element={<TicketTierManagementPage />}',
      'path="ticketing/tier/:tierId/edit"',
      'path="pricing" element={<EventPricingConfigPage />}',
      'path="preview" element={<PricingPreviewPage />}',
      'path="analytics" element={<SalesAnalyticsDashboardPage />}',
      'path="analytics/detailed" element={<DetailedAnalyticsPage />}',
      'path="/organizer/analytics/compare"',
      'path="/dashboard/organizer"',
      'path="inventory" element={<TicketInventoryDashboardPage />}',
      'path="/events"',
      'path="/events/:eventId"',
      'path="/events/category/:categoryId"',
      'path="/events/calendar"',
      'path="/cart" element={<AttendeeLayout><CartPage /></AttendeeLayout>}',
      'path="/checkout" element={<ProtectedRoute><AttendeeLayout><CheckoutPage /></AttendeeLayout></ProtectedRoute>}',
      'path="/order/:orderId/confirmation"',
      'path="/my-tickets"',
    ];
    for (const route of expected) {
      expect(src, route).toContain(route);
    }
    // Calendar must not be swallowed by /events/:eventId: react-router
    // ranks static above dynamic, and both are declared.
    expect(src.indexOf('path="/events/calendar"')).toBeGreaterThan(-1);
    expect(src.indexOf('path="/events/:eventId"')).toBeGreaterThan(-1);
  });
});

describe('PRD steps 121-130 routing & navigation', () => {
  const src = appSource as string;

  it('121 fraud dashboard is admin-guarded, lazy, and in admin nav', () => {
    expect(src).toContain('path="fraud/dashboard" element={<FraudDetectionDashboardPage />}');
    expect(src).toContain("const FraudDetectionDashboardPage = lazy(");
    expect(adminLayoutSource).toContain("to: '/admin/fraud/dashboard', label: 'Fraud Detection'");
  });

  it('122 delivery routes exist; delivery-preferences redirects to the one ticket-delivery page', () => {
    expect(src).toContain('path=":ticketId/status" element={<TicketStatusPage />}');
    expect(src).toContain('path="delivery/dashboard" element={<AdminDeliveryDashboardPage />}');
    expect(src).toContain('path="delivery-preferences" element={<Navigate to="/settings/delivery-settings" replace />}');
    // Settings nav targets the DeliverySettingsPage route; the legacy
    // delivery-preferences alias redirects there (no duplicate page).
    expect(settingsLayoutSource).toContain("to: '/settings/delivery-settings'");
  });

  it('123 dashboard/tickets routes are protected with ticket detail nested', () => {
    expect(src).toContain('path="/dashboard" element={<ProtectedRoute>');
    expect(src).toContain('path=":ticketId" element={<TicketDetailPage />}');
    expect(attendeeLayoutSource).toContain("to: '/my-tickets'");
    expect(attendeeLayoutSource).toContain("to: '/dashboard'");
  });

  it('124 venue check-in deep link is role-guarded before redirecting', () => {
    expect(src).toContain(
      'path="/venue/check-in/:eventId" element={<ProtectedRoute requiredRoles={[\'venue_staff\', \'organizer\', \'admin\']}><VenueCheckInRedirect /></ProtectedRoute>}',
    );
    expect(src).toContain(
      'path="/venue/check-in" element={<ProtectedRoute requiredRoles={[\'venue_staff\', \'organizer\', \'admin\']}><VenueCheckInRedirect /></ProtectedRoute>}',
    );
  });

  it('125 all five check-in routes are guarded and linked from authenticated layouts', () => {
    for (const p of ['/check-in', '/check-in/search', '/check-in/stats', '/check-in/export', '/check-in/history']) {
      expect(src, p).toContain(`path="${p}" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}>`);
    }
    // Check-In lives in the account menu / organizer dashboard, not the
    // trimmed attendee top bar (overflow fix).
    expect(attendeeLayoutSource).not.toContain("label: 'Check-In'");
    expect(dashboardLayoutSource).toContain("to: '/check-in',");
  });

  it('126/127 template pages are routed under admin settings with nav entries', () => {
    expect(adminSettingsSource).toContain('path="email-templates/*"');
    expect(adminSettingsSource).toContain('path="push-templates/*"');
    expect(adminLayoutSource).toContain("to: '/admin/settings/email-templates'");
    expect(adminLayoutSource).toContain("to: '/admin/settings/push-templates'");
  });

  it('126/127/130 unknown admin-settings paths get a not-found view, not a blank outlet', () => {
    expect(adminSettingsSource).toContain('<Route path="*" element={<AdminSettingsNotFoundPage />} />');
  });

  it('128 refund routes exist and the tickets layout labels refund views', () => {
    expect(src).toContain('path=":ticketId/refund-request" element={<UserRefundRequestPage />}');
    expect(src).toContain('path=":ticketId/refund-status" element={<UserRefundStatusPage />}');
    expect(src).toContain('path="refunds" element={<AdminRefundDashboardPage />}');
    expect(myTicketsLayoutSource).toContain('Refund Status');
    expect(myTicketsLayoutSource).toContain('Request Refund');
  });

  it('129 payout dashboards are role-guarded and organizer payouts is not a dead end', () => {
    expect(src).toContain('path="/organizer/payouts" element={<ProtectedRoute requiredRole="organizer">');
    expect(src).toContain('path="settlements/dashboard" element={<AdminSettlementDashboardPage />}');
    expect(adminLayoutSource).toContain("to: '/admin/settlements/dashboard', label: 'Settlements'");
    expect(organizerPayoutSource).toContain('to="/dashboard/organizer"');
    expect(organizerPayoutSource).toContain('to="/organizer/payouts"');
  });

  it('130 no duplicate admin route table; admin layout hooks run before the role early-return', () => {
    const layout = adminLayoutSource as string;
    expect(layout.indexOf('useEffect(')).toBeGreaterThan(-1);
    expect(layout.indexOf('useEffect(')).toBeLessThan(layout.indexOf('if (!isAdmin)'));
  });
});

describe('PRD steps 131-135 routing & navigation', () => {
  const src = appSource as string;

  it('131 compliance pages nest inside the admin-guarded subtree with Compliance nav', () => {
    const adminStart = src.indexOf('<Route path="/admin" element={<ProtectedRoute requiredRole="admin"');
    const audit = src.indexOf('path="compliance/audit-logs" element={<AuditLogsViewerPage />}');
    const reports = src.indexOf('path="compliance/reports" element={<ComplianceReportsPage />}');
    const adminCatchAll = src.indexOf('path="*" element={<AdminNotFoundPage />}');
    expect(adminStart).toBeGreaterThan(-1);
    expect(audit).toBeGreaterThan(adminStart);
    expect(reports).toBeGreaterThan(audit);
    expect(adminCatchAll).toBeGreaterThan(reports);
    expect(adminLayoutSource).toContain("to: '/admin/compliance/audit-logs', label: 'Audit Logs'");
    expect(adminLayoutSource).toContain("to: '/admin/compliance/reports', label: 'Compliance Reports'");
    expect(adminLayoutSource).toContain("group: 'compliance'");
  });

  it('132 device token header is attached centrally and Sync Now is reachable', () => {
    expect(apiSource).toContain("config.headers['X-Device-Token'] = deviceToken");
    expect(deviceSyncSource).toContain('useOfflineSync()');
    expect(deviceSyncSource).toContain('useDeviceToken()');
    expect(deviceSyncSource).toContain('Registered devices');
  });

  it('133 accessibility/language/device-sync nest under protected settings with nav + back link', () => {
    const settingsStart = src.indexOf('<Route path="/settings" element={<ProtectedRoute>');
    for (const route of [
      'path="accessibility" element={<AccessibilitySettingsPage />}',
      'path="language" element={<LanguagePreferencePage />}',
      'path="device-localization" element={<Navigate to="/settings/offline-sync" replace />}',
    ]) {
      expect(src.indexOf(route), route).toBeGreaterThan(settingsStart);
    }
    expect(settingsLayoutSource).toContain("to: '/settings/accessibility'");
    expect(settingsLayoutSource).toContain("to: '/settings/language'");
    expect(settingsLayoutSource).toContain("to: '/settings/offline-sync'");
    expect(settingsLayoutSource).not.toContain("to: '/settings/device-localization'");
    expect(settingsLayoutSource).toContain('Back to Settings');
  });

  it('134 developer portal is organizer-guarded with Access Denied and organizer-only nav', () => {
    expect(src).toContain(
      'path="/developer" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access the developer portal." />}><DeveloperPortalPage /></ProtectedRoute>}',
    );
    // Developer lives in the organizer dashboard nav, not the trimmed
    // public header (which overflowed for multi-role users).
    expect(dashboardLayoutSource).toContain("to: '/developer',\n      label: 'Developer'");
  });

  it('135 payment pages are nested, guarded, linked, and carry breadcrumbs/back', () => {
    expect(src).toContain('path="payment-methods" element={<PaymentMethodsPage />}');
    expect(settingsLayoutSource).toContain("to: '/settings/payment-methods'");
    const orgSettings = src.indexOf('path="/organizer/settings"');
    const orgPayments = src.indexOf('path="payments" element={<OrganizerPaymentSettingsPage />}');
    expect(orgSettings).toBeGreaterThan(-1);
    expect(orgPayments).toBeGreaterThan(orgSettings);
    expect(src).toContain('message="Only organizers can access organizer settings."');
    expect(organizerSettingsLayoutSource).toContain("to: '/organizer/settings/payments'");
    expect(organizerSettingsLayoutSource).toContain("label: 'Payment Settings'");
    // Single back link: SettingsLayout provides it; the page header
    // must not add a second one.
    expect(paymentMethodsSource).not.toContain('backTo="/settings"');
    expect(paymentMethodsSource).toContain("{ label: 'Settings', to: '/settings' }");
    expect(organizerPaymentSource).toContain("backTo=\"/organizer/settings\"");
    expect(organizerPaymentSource).toContain("{ label: 'Organizer Settings', to: '/organizer/settings' }");
  });
});

describe('organizer settings dashboard shell', () => {
  it('settings and profile-settings routes nest inside DashboardLayout', () => {
    const src = appSource as string;
    const settingsStart = src.indexOf('path="/organizer/settings"');
    const settingsBlock = src.slice(settingsStart, src.indexOf('path="/offline-tickets"', settingsStart));
    expect(settingsBlock).toContain('<DashboardLayout />');
    expect(settingsBlock).toContain('<Route element={<OrganizerSettingsLayout />}>');
    expect(settingsBlock).toContain('path="payments" element={<OrganizerPaymentSettingsPage />}');

    const profileStart = src.indexOf('path="/organizer/profile/settings"');
    const profileBlock = src.slice(profileStart, src.indexOf('path="/notifications"', profileStart));
    expect(profileBlock).toContain('<DashboardLayout />');
    expect(profileBlock).toContain('<Route index element={<OrganizerProfileSettingsPage />} />');

    // Generic 'Dashboard' title suppressed where pages carry their own.
    expect(dashboardLayoutSource).toContain("!location.pathname.startsWith('/organizer/settings')");
    expect(dashboardLayoutSource).toContain("location.pathname !== '/organizer/profile/settings'");
  });
});
