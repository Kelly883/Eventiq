import React, { useEffect, useState, Suspense, lazy, useRef } from 'react';
import { Routes, Route, Navigate, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
// useLocation already imported above
import { LoadingSpinner, ErrorBoundary } from './features/common';
import BrandLogo from './features/common/components/BrandLogo';
import ToastContainer from './features/notifications/components/ToastContainer';
import SessionModal from './features/auth/components/SessionModal';
import { useFCMTokenSync } from './features/push-notifications/hooks/useFCMTokenSync';
import { useForegroundPushNotifications } from './features/push-notifications/hooks/useForegroundPushNotifications';
import NotificationBell from './features/notifications/components/NotificationBell';
import CartNavLink from './features/checkout/components/CartNavLink';
import { ProtectedRoute, PublicRoute } from './features/auth/components/RouteGuards';
import { useAuthContext } from './features/auth/context/AuthContext';
import { safeRedirectPath, normalizeFromPath } from './features/auth/utils';
import { getUserRoles } from './lib/authRoles';
import { api, showToast } from './lib/api';
import { useTranslation } from 'react-i18next';
import './App.css';
import './features/homepage/homepage.css';
import Homepage from './features/homepage/Homepage';

const SalesAnalyticsDashboardPage = lazy(() => import('./features/analytics/pages/SalesAnalyticsDashboardPage'));
const NotFoundPage = lazy(() => import('./features/common/pages/NotFoundPage'));
const DetailedAnalyticsPage = lazy(() => import('./features/analytics/pages/DetailedAnalyticsPage'));
const AnalyticsComparisonPage = lazy(() => import('./features/analytics/pages/AnalyticsComparisonPage'));
const AnalyticsRedirectPage = lazy(() => import('./features/analytics/pages/AnalyticsRedirectPage'));
const OrganizerDashboardPage = lazy(() => import('./features/dashboard/pages').then(m => ({ default: m.OrganizerDashboardPage })));
const CheckInDashboardPage = lazy(() => import('./features/check-in').then(m => ({ default: m.CheckInDashboardPage })));
const CheckInSearchPage = lazy(() => import('./features/check-in/pages/CheckInSearchPage'));
const CheckInStatsPage = lazy(() => import('./features/check-in/pages/CheckInStatsPage'));
const CheckInExportPage = lazy(() => import('./features/check-in/pages/CheckInExportPage'));
const CheckInHistoryPage = lazy(() => import('./features/check-in/pages/CheckInHistoryPage'));
const BulkCheckInPage = lazy(() => import('./features/check-in/pages/BulkCheckInPage'));
const VenueStaffEventsPage = lazy(() => import('./features/venue-staff/pages/VenueStaffEventsPage'));
const VenueStaffDashboardPage = lazy(() => import('./features/venue-staff/pages/VenueStaffDashboardPage'));
const NotificationsInboxPage = lazy(() => import('./features/notifications/pages/NotificationsInboxPage'));
const FavoritesPage = lazy(() => import('./features/favorites/FavoritesPage'));
const EventBrowsePage = lazy(() => import('./features/events/pages/EventBrowsePage'));
const EventDetailPage = lazy(() => import('./features/events/pages/EventDetailPage'));
const CategoryBrowsePage = lazy(() => import('./features/events/pages/CategoryBrowsePage'));
const EventCalendarPage = lazy(() => import('./features/events-calendar/pages/EventCalendarPage'));
const TicketStatusPage = lazy(() => import('./features/ticket-delivery/pages/TicketStatusPage'));
const DeliveryStatusPage = lazy(() => import('./features/ticket-delivery/pages').then(m => ({ default: m.DeliveryStatusPage })));
const AdminDashboardPage = lazy(() => import('./features/admin/pages/AdminDashboardPage'));
const AdminNotFoundPage = lazy(() => import('./features/admin/pages/AdminNotFoundPage'));
const AdminSettingsPage = lazy(() => import('./features/admin/pages/AdminSettingsPage'));
const AdminUserManagementPage = lazy(() => import('./features/admin/pages/AdminUserManagementPage'));
const AdminEventModerationPage = lazy(() => import('./features/admin/pages/AdminEventModerationPage'));
const AdminRoleManagementPage = lazy(() => import('./features/roles/pages/AdminRoleManagementPage'));
const AdminApprovalsPage = lazy(() => import('./features/admin/pages/AdminApprovalsPage'));
const FraudDetectionDashboardPage = lazy(() => import('./features/fraud/pages/FraudDetectionDashboardPage'));
const AdminDeliveryDashboardPage = lazy(() => import('./features/ticket-delivery/pages/AdminDeliveryDashboardPage'));
const AdminAnalyticsPage = lazy(() => import('./features/analytics/pages/AdminAnalyticsPage'));
const AdminSettlementDashboardPage = lazy(() => import('./features/payouts/pages/AdminSettlementDashboardPage'));
const AdminPaymentReconciliationPage = lazy(() => import('./features/admin/pages/AdminPaymentReconciliationPage'));
const AdminRefundDashboardPage = lazy(() => import('./features/refunds/pages/AdminRefundDashboardPage'));
const AuditLogsViewerPage = lazy(() => import('./features/compliance/pages/AuditLogsViewerPage'));
const ComplianceReportsPage = lazy(() => import('./features/compliance/pages/ComplianceReportsPage'));
const UserPermissionsPage = lazy(() => import('./features/roles/pages/UserPermissionsPage'));
const LoginPage = lazy(() => import('./features/auth/pages').then(m => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('./features/auth/pages').then(m => ({ default: m.RegisterPage })));
const AdminRegisterPage = lazy(() => import('./features/auth/pages').then(m => ({ default: m.AdminRegisterPage })));
const ForgotPasswordPage = lazy(() => import('./features/auth/pages').then(m => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import('./features/auth/pages').then(m => ({ default: m.ResetPasswordPage })));
const OrganizerPublicProfilePage = lazy(() => import('./features/organizer-profile/pages/OrganizerPublicProfilePage'));
const OrganizerProfileEditPage = lazy(() => import('./features/organizer-profile/pages/OrganizerProfileEditPage'));
const OrganizerProfileSettingsPage = lazy(() => import('./features/organizer-profile/pages/OrganizerProfileSettingsPage'));
const OrganizerProfileView = lazy(() => import('./features/organizer-profile/components/OrganizerProfileView'));
const OrganizerEventListPage = lazy(() => import('./features/events/pages/OrganizerEventListPage'));
const EventCreatePage = lazy(() => import('./features/events/pages/EventCreatePage'));
const EventEditPage = lazy(() => import('./features/events/pages/EventEditPage'));
const OrganizerEventOverviewPage = lazy(() => import('./features/events/pages/OrganizerEventOverviewPage'));
const CartPage = lazy(() => import('./features/checkout/pages/CartPage'));
const CheckoutPage = lazy(() => import('./features/checkout/pages/CheckoutPage'));
const CheckoutCallbackPage = lazy(() => import('./features/checkout/pages/CheckoutCallbackPage'));
const OrderConfirmationPage = lazy(() => import('./features/checkout/pages/OrderConfirmationPage'));
const UserTicketsDashboardPage = lazy(() => import('./features/tickets/pages/UserTicketsDashboardPage'));
const TicketDetailPage = lazy(() => import('./features/tickets/pages/TicketDetailPage'));
const UserDashboardPage = lazy(() => import('./features/dashboard/pages/UserDashboardPage'));
const AttendeeLayout = lazy(() => import('./features/dashboard/components/AttendeeLayout'));
const TicketInventoryDashboardPage = lazy(() => import('./features/ticket-inventory/pages').then(m => ({ default: m.TicketInventoryDashboardPage })));
const TicketTierManagementPage = lazy(() => import('./features/ticketing/pages').then(m => ({ default: m.TicketTierManagementPage })));
const EventPricingConfigPage = lazy(() => import('./features/pricing/pages').then(m => ({ default: m.EventPricingConfigPage })));
const PricingPreviewPage = lazy(() => import('./features/pricing/pages').then(m => ({ default: m.PricingPreviewPage })));
const OrganizerEventLayout = lazy(() => import('./features/events/components/OrganizerEventLayout'));
const OrganizerEventCatchAllRedirect = lazy(() => import('./features/events/components/OrganizerEventLayout').then(m => ({ default: m.OrganizerEventCatchAllRedirect })));
const SettingsLayout = lazy(() => import('./features/settings/components/SettingsLayout'));
const AccessibilitySettingsPage = lazy(() => import('./features/settings/pages/AccessibilitySettingsPage'));
const LanguagePreferencePage = lazy(() => import('./features/settings/pages/LanguagePreferencePage'));
const DeviceLocalizationSyncPage = lazy(() => import('./features/settings/pages/DeviceLocalizationSyncPage'));
const OfflineSyncSettingsPage = lazy(() => import('./features/offline/pages/OfflineSyncSettingsPage'));
const OfflineTicketsPage = lazy(() => import('./features/offline/pages/OfflineTicketsPage'));
const SettingsNotFoundPage = lazy(() => import('./features/settings/pages/SettingsNotFoundPage'));
const AccountSettingsPage = lazy(() => import('./features/settings/pages/AccountSettingsPage'));
const NotificationPreferencesPage = lazy(() => import('./features/settings/pages/NotificationPreferencesPage'));
const DeliverySettingsPage = lazy(() => import('./features/ticket-delivery/pages/DeliverySettingsPage'));
const EmailVerifyPage = lazy(() => import('./features/settings/pages/EmailVerifyPage'));
const MyTicketsLayout = lazy(() => import('./features/tickets/components/MyTicketsLayout'));
const AdminLayout = lazy(() => import('./features/admin/components/AdminLayout'));
const DashboardLayout = lazy(() => import('./features/dashboard/components/DashboardLayout'));
const AccessDeniedPage = lazy(() => import('./features/common').then(m => ({ default: m.AccessDeniedPage })));
const MyOrganizerProfilePage = lazy(() => import('./features/organizer-profile/pages/MyOrganizerProfilePage'));
const OrganizerPayoutDashboardPage = lazy(() => import('./features/payouts/pages/OrganizerPayoutDashboardPage'));
const BecomeOrganizerPage = lazy(() => import('./features/organizer-onboarding/pages/BecomeOrganizerPage'));
const OrganizerVerificationPage = lazy(() => import('./features/organizer-onboarding/pages/OrganizerVerificationPage'));
const AdminOrganizersPage = lazy(() => import('./features/organizer-onboarding/pages/AdminOrganizersPage'));
const DeveloperPortalPage = lazy(() => import('./features/developer/pages/DeveloperPortalPage'));
const UserRefundRequestPage = lazy(() => import('./features/refunds/pages/UserRefundRequestPage'));
const UserRefundStatusPage = lazy(() => import('./features/refunds/pages/UserRefundStatusPage'));
const OrganizerSettingsLayout = lazy(() => import('./features/payment/components/OrganizerSettingsLayout'));
const OrganizerSettingsPage = lazy(() => import('./features/payment/pages/OrganizerSettingsPage'));
const PaymentMethodsPage = lazy(() => import('./features/payment/pages/PaymentMethodsPage'));
const OrganizerPaymentSettingsPage = lazy(() => import('./features/payment/pages/OrganizerPaymentSettingsPage'));
const TrustSafetyPage = lazy(() => import('./features/static-pages/pages/TrustSafetyPage'));
const AboutPage = lazy(() => import('./features/static-pages/pages/AboutPage'));
const ContactPage = lazy(() => import('./features/static-pages/pages/ContactPage'));
const HelpPage = lazy(() => import('./features/static-pages/pages/HelpPage'));
  const RefundPolicyPage = lazy(() => import('./features/static-pages/pages/RefundPolicyPage'));
  const TermsPage = lazy(() => import('./features/static-pages/pages/TermsPage'));
  const ComponentTestPage = import.meta.env.DEV ? lazy(() => import('./features/auth/pages/ComponentTestPage')) : null;
// Dev-only gallery: gating the import itself (not just the route) keeps
// the chunk out of the production bundle entirely.
const DiscoveryComponentsGallery = import.meta.env.DEV ? lazy(() => import('./features/events/pages/DiscoveryComponentsGallery')) : null;
// Dev-only gallery: gating the import itself (not just the route) keeps
// the chunk out of the production bundle entirely.
const DashboardComponentsGallery = import.meta.env.DEV ? lazy(() => import('./features/dashboard/pages/DashboardComponentsGallery')) : null;
// Dev-only gallery: gating the import itself (not just the route) keeps
// the chunk out of the production bundle entirely.
const CalendarComponentsGallery = import.meta.env.DEV ? lazy(() => import('./features/events-calendar/pages/CalendarComponentsGallery')) : null;
// Dev-only gallery: gating the import itself (not just the route) keeps
// the chunk out of the production bundle entirely.
const CheckoutComponentsGallery = import.meta.env.DEV ? lazy(() => import('./features/checkout/pages/CheckoutComponentsGallery')) : null;
// Dev-only gallery: gating the import itself (not just the route) keeps
// the chunk out of the production bundle entirely.
const EventComponentsGallery = import.meta.env.DEV ? lazy(() => import('./features/events/pages/EventComponentsGallery')) : null;

const AUTH_PAGES = ['/login', '/register', '/admin-register', '/forgot-password', '/reset-password', '/access-denied'];

/**
 * renders the "profile not set up yet" state for the logged-in organizer
   when /organizer/profile is accessed without a dynamic segment.
   Falls back to /my/profile if no organizer session.
 */
const OrganizerProfileNotSetUpPage = () => {
  const { organizerId } = useAuthContext();

  return organizerId ? (
    <OrganizerProfileView organizerId={organizerId} />
  ) : (
    <Navigate to="/my/profile" replace />
  );
};

/**
 * Backward compatibility: public profiles moved from /organizer/:id to
 * /o/:id. Previously shared links keep working; query strings survive.
 */
const OrganizerProfileCompatRedirect = () => {
  const { organizerId } = useParams();
  const location = useLocation();

  return <Navigate to={`/o/${organizerId}${location.search}`} replace />;
};


/**
 * /venue/check-in/:eventId was folded into the unified check-in desk.
 * Bookmarks and older links keep working by carrying the event into
 * /check-in?eventId=… (any extra query params survive too).
 */
const VenueCheckInRedirect = ({ eventId: eventIdParam = null }) => {
  const params = useParams();
  const location = useLocation();
  const eventId = eventIdParam ?? params.eventId;

  const query = new URLSearchParams(location.search);
  if (eventId) query.set('eventId', eventId);
  const qs = query.toString();

  return <Navigate to={`/check-in${qs ? `?${qs}` : ''}`} replace />;
}
/** PRD 206 /check-in/:eventId -> unified desk ?eventId= (extra query survives). */
function CheckInEventRedirect() {
  const { eventId } = useParams();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (eventId) params.set('eventId', eventId);
  const qs = params.toString();
  return <Navigate to={`/check-in${qs ? `?${qs}` : ''}`} replace />;
};

/**
 * PRD 256: /events/calendar/day/:date is a deep link into the calendar
 * day panel (an overlay on the calendar page, not its own page).
 * Preserve any filter query params; the calendar validates the date.
 */
const CalendarDayRedirect = () => {
  const { date } = useParams();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (date) params.set('selectedDate', date);
  const qs = params.toString();
  return <Navigate to={`/events/calendar${qs ? `?${qs}` : ''}`} replace />;
};

const OfflineSyncSettingsRedirect = () => {
  const location = useLocation();
  return <Navigate to={`/settings/offline-sync${location.search}`} replace />;
};

const hasAnyRole = (roles, ...names) => names.some((n) => roles.includes(n));

// Visibility rules keep the nav honest: users only see destinations they can
// actually reach. Public routes stay visible to everyone.
// Labels are plain text — the EventIQ header is for public/marketing pages
// (events, cart) and uses the design system link styling below.
const NAV_ITEMS = [
  {
    to: '/events',
    label: 'Browse Events', labelKey: 'nav.browseEvents',
    visible: () => true,
  },
  {
    to: '/events/calendar',
    label: 'Calendar', labelKey: 'nav.calendar',
    visible: () => true,
  },
  {
    to: '/cart',
    label: 'Cart', labelKey: 'nav.cart',
    visible: () => true,
  },
  {
    to: '/dashboard',
    label: 'Dashboard', labelKey: 'nav.dashboard',
    visible: (isLoggedIn) => isLoggedIn,
  },
  {
    to: '/my-tickets',
    label: 'My Tickets', labelKey: 'nav.myTickets',
    visible: (isLoggedIn) => isLoggedIn,
  },
  {
    to: '/favorites',
    label: 'Favorites', labelKey: 'nav.favorites',
    visible: (isLoggedIn) => isLoggedIn,
  },
  {
    to: '/notifications',
    label: 'Notifications', labelKey: 'nav.notifications',
    visible: (isLoggedIn) => isLoggedIn,
  },
  {
    to: '/settings',
    label: 'Settings', labelKey: 'nav.settings',
    visible: (isLoggedIn) => isLoggedIn,
  },
  {
    // Signed-in non-organizers get the onboarding entry; organizers get
    // create-event instead (below). Guests use the homepage/header entry,
    // which returns them here after login.
    to: '/dashboard/become-organizer',
    label: 'Become an organizer', labelKey: 'nav.becomeOrganizer',
    visible: (isLoggedIn, roles) => isLoggedIn && !hasAnyRole(roles, 'organizer'),
  },
  {
    to: '/organizer/events/create',
    label: 'Create event', labelKey: 'nav.createEvent',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'organizer'),
  },
  {
    to: '/dashboard/organizer',
    label: 'Organizer Dashboard', labelKey: 'nav.organizerDashboard',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'organizer'),
  },
  {
    // PRD 246: direct route to the organizer's event list.
    to: '/organizer/events',
    label: 'My Events', labelKey: 'nav.myEvents',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'organizer'),
  },
  {
    to: '/venue/dashboard',
    label: 'Venue Dashboard', labelKey: 'nav.venueDashboard',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'venue_staff', 'organizer', 'admin'),
  },
  {
    to: '/check-in',
    label: 'Check-In', labelKey: 'nav.checkIn',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'venue_staff', 'organizer', 'admin'),
  },
  {
    to: '/admin/dashboard',
    label: 'Admin', labelKey: 'nav.admin',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'admin'),
  },
  {
    to: '/organizer/payouts',
    label: 'Payouts', labelKey: 'nav.payouts',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'organizer'),
  },
  {
    to: '/developer',
    label: 'Developer', labelKey: 'nav.developer',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'organizer'),
  },
  {
    to: '/organizer/settings',
    label: 'Organizer Settings', labelKey: 'nav.organizerSettings',
    visible: (_isLoggedIn, roles) => hasAnyRole(roles, 'organizer'),
  },
];

// Route changes start at the top; hash links (e.g. /#categories) keep
// their target and are handled by the destination page.
const ScrollToTop = () => {
  const location = useLocation();
  useEffect(() => {
    if (!location.hash) window.scrollTo(0, 0);
  }, [location.pathname, location.hash]);
  return null;
};

function App() {
  const { t } = useTranslation();
  useFCMTokenSync();
  useForegroundPushNotifications();
  const location = useLocation();
  const navigate = useNavigate();
  // location is now reactive — header visibility updates on route changes
  const { user, logout, sessionExpired, refreshAuth } = useAuthContext();
  const isLoggedIn = Boolean(user);
  const roles = getUserRoles(user);
  const isAuthPage = AUTH_PAGES.some((path) => location.pathname === path);
  const isHomepage = location.pathname === '/';

  // (Removed: a "Session Expiring" toast fired 55s after every login
  // regardless of activity. Real expiry is enforced server-side and the
  // idle timer in AuthContext warns at actual inactivity timeout.)

  // Listen for auth-driven redirects emitted by AuthContext (e.g. session
  // expiry / cross-tab logout). We navigate via the router (SPA) instead of a
  // hard reload so unauthenticated users never cascade into a reload loop.
  const currentLocationRef = useRef(location);
  useEffect(() => {
    currentLocationRef.current = location;
  }, [location]);
  useEffect(() => {
    const handleRedirectLogin = () => {
      const loc = currentLocationRef.current;
      if (loc.pathname === '/login') return;
      navigate('/login', { replace: true, state: { from: loc } });
    };
    window.addEventListener('eventiq:redirect-login', handleRedirectLogin);
    return () => window.removeEventListener('eventiq:redirect-login', handleRedirectLogin);
  }, [navigate]);

  const processedFromRef = useRef(null);

  useEffect(() => {
    if (!user || !location.state?.from || location.pathname !== '/login') return;
    const fromPath = normalizeFromPath(location.state.from);

    if (processedFromRef.current === fromPath) return;
    processedFromRef.current = fromPath;

    const safePath = safeRedirectPath(fromPath, user, '/dashboard');
    if (safePath === location.pathname) return;
    navigate(safePath, { replace: true });
  }, [user, location.state?.from, location.pathname, navigate, processedFromRef]);

  // Track if recovery banner has been dismissed in this session
  const [recoveryBannerDismissed, setRecoveryBannerDismissed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  useEffect(() => { setMobileMenuOpen(false); }, [location.pathname]);
  // PRD 268: subtle global offline indicator (logged-in only, so guests
  // who never use offline tickets are unaffected).
  const [isOffline, setIsOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine);
  useEffect(() => {
    const on = () => setIsOffline(false);
    const off = () => setIsOffline(true);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // Session modal state — shows a proper modal overlay when session expires
  const [sessionModal, setSessionModal] = useState({ isOpen: false, title: '', message: '', type: 'warning' });

  // Listen for session-expired events from the api interceptor. Only
  // show the modal if this tab actually had a signed-in user — a guest
  // (e.g. verifying a cart) has no session to expire and must not be
  // interrupted. AuthContext may clear `user` before this listener
  // runs, so track "was logged in" in a ref.
  const wasLoggedInRef = useRef(false);
  useEffect(() => {
    if (user) wasLoggedInRef.current = true;
  }, [user]);
  useEffect(() => {
    const handleSessionExpired = () => {
      if (!wasLoggedInRef.current) return;
      wasLoggedInRef.current = false;
      setSessionModal({
        isOpen: true,
        title: 'Session Expired',
        message: 'Your session has expired. Please log in again to continue.',
        type: 'warning',
      });
    };

    const handleSessionExtended = () => {
      setSessionModal({
        isOpen: true,
        title: 'Session Extended',
        message: 'Your session has been extended. You can continue using the application.',
        type: 'success',
      });
      // Auto-dismiss after 3 seconds
      setTimeout(() => setSessionModal((prev) => ({ ...prev, isOpen: false })), 3000);
    };

    window.addEventListener('session-expired', handleSessionExpired);
    window.addEventListener('session-extended', handleSessionExtended);
    return () => {
      window.removeEventListener('session-expired', handleSessionExpired);
      window.removeEventListener('session-extended', handleSessionExtended);
    };
  }, []);

  // The expiry redirect lands on /login; don't leave the modal sitting
  // over the login form (the return path is already in router state).
  useEffect(() => {
    if (isAuthPage) {
      setSessionModal((prev) => (prev.isOpen ? { ...prev, isOpen: false } : prev));
    }
  }, [isAuthPage]);

  // Show banner when deep-link recovery is active — not on the homepage itself
  const recoveryPath = normalizeFromPath(location.state?.from);
  const recoveryBanner =
    user && location.state?.from && location.pathname !== '/' && !recoveryBannerDismissed ? (
      <div
        key="recovery-banner"
        className="app-recovery-banner"
        role="alert"
      >
        <div className="app-recovery-banner-inner">
          <p>
            <strong>Remembering where you wanted to go&hellip;</strong>
            navigating back to {recoveryPath}…
          </p>
          <button
            onClick={() => setRecoveryBannerDismissed(true)}
            className="app-recovery-banner-btn"
          >
            Don't show again
          </button>
        </div>
      </div>
    ) : null;

  return (
    <>
      <ScrollToTop />
    <div className="app-shell">
      <noscript>
        <div className="app-noscript">
          <div>
            <h2>JavaScript Required</h2>
            <p>EventIQ requires JavaScript to function properly. Please enable JavaScript in your browser settings to access all features including admin route protection, session management, and interactive elements.</p>
            <p>If JavaScript is disabled, the server-side authentication middleware will still protect admin routes, but the interactive user interface will not be available.</p>
          </div>
        </div>
      </noscript>
      <ToastContainer />
      <SessionModal
        isOpen={sessionModal.isOpen}
        title={sessionModal.title}
        message={sessionModal.message}
        type={sessionModal.type}
        primaryActionLabel={sessionModal.type === 'warning' ? 'Sign in' : undefined}
        onPrimaryAction={sessionModal.type === 'warning' ? () => {
          setSessionModal((prev) => ({ ...prev, isOpen: false }));
          navigate('/login', { replace: true, state: { from: currentLocationRef.current } });
        } : undefined}
        secondaryActionLabel={sessionModal.type === 'warning' ? 'Dismiss' : undefined}
        onSecondaryAction={() => setSessionModal((prev) => ({ ...prev, isOpen: false }))}
        onClose={() => setSessionModal((prev) => ({ ...prev, isOpen: false }))}
      />
      {recoveryBanner}
      {isOffline && user && location.pathname !== '/offline-tickets' && (
        <div className="app-recovery-banner" role="status">
          <div className="app-recovery-banner-inner">
            <p><strong>{t('nav.offlineMessage', { defaultValue: 'You are offline.' })}</strong> {t('nav.offlineTicketsAvailable', { defaultValue: 'Cached tickets remain available.' })}</p>
            <NavLink to="/offline-tickets" className="app-recovery-banner-btn">{t('nav.offlineTickets', { defaultValue: 'Offline tickets' })}</NavLink>
          </div>
        </div>
      )}
      {/* Navigation Bar — hidden on auth pages, homepage, and authenticated app layouts
          (DashboardLayout, AdminLayout, MyTicketsLayout, SettingsLayout, etc. have their own headers) */}
      {!isAuthPage && !isHomepage && !location.pathname.startsWith('/events') && !location.pathname.startsWith('/dashboard') && !location.pathname.startsWith('/admin') && !location.pathname.startsWith('/my-tickets') && !location.pathname.startsWith('/settings') && !location.pathname.startsWith('/organizer') && !location.pathname.startsWith('/venue') && !location.pathname.startsWith('/check-in') && !location.pathname.startsWith('/notifications') && !location.pathname.startsWith('/favorites') && !location.pathname.startsWith('/cart') && !location.pathname.startsWith('/checkout') && !location.pathname.startsWith('/order') && (
        <header className="app-header">
          <div className="app-header-inner">
            {/* Logo */}
            <NavLink to="/" className="app-brand" aria-label={t('nav.homeLabel', { defaultValue: 'EventIQ home' })}>
              <BrandLogo />
            </NavLink>

            <CartNavLink className={({ isActive }) => `app-header-link app-header-cart-mobile ${isActive ? 'active' : ''}`} />
            <button
              type="button"
              className="app-header-menu-toggle"
              aria-expanded={mobileMenuOpen}
              aria-controls="app-header-menu"
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              <span aria-hidden="true">{mobileMenuOpen ? '✕' : '☰'}</span>
            </button>
            <div id="app-header-menu" className={`app-header-menu${mobileMenuOpen ? ' is-open' : ''}`}>
            {/* Navigation Links — filtered by auth state and role so users
                never see destinations they cannot access */}
            <nav className="app-header-nav" aria-label={t('nav.mainNavigation', { defaultValue: 'Main' })}>
              {NAV_ITEMS.map((item) => {
                if (!item.visible(isLoggedIn, roles)) return null;
                if (item.to === '/cart') {
                  return (
                    <CartNavLink
                      key={item.to}
                      className={({ isActive }) =>
                        `app-header-link app-header-link--cart ${isActive ? 'active' : ''}`
                      }
                      onClick={() => setMobileMenuOpen(false)}
                    />
                  );
                }
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileMenuOpen(false)}
                    className={({ isActive }) =>
                      `app-header-link ${isActive ? 'active' : ''}`
                    }
                  >
                    {t(item.labelKey, { defaultValue: item.label })}
                  </NavLink>
                );
              })}
            </nav>

            {/* Auth buttons */}
            <div className="app-header-actions">
            {user ? (
              <>
                <NotificationBell />
                <NavLink
                  to="/settings/account"
                  className={({ isActive }) =>
                    `app-header-link ${isActive ? 'active' : ''}`
                  }
                >
                  {t('nav.myProfile', { defaultValue: 'My Profile' })}
                </NavLink>
                <button
                  type="button"
                  onClick={async () => {
                    await logout();
                    navigate('/login', { replace: true });
                  }}
                  className="app-header-link"
                >
                  {t('nav.signOut', { defaultValue: 'Sign Out' })}
                </button>
              </>
            ) : (
              <NavLink
                to="/login"
                className={({ isActive }) =>
                  `app-header-link ${isActive ? 'active' : ''}`
                }
              >
                {t('nav.signIn', { defaultValue: 'Sign In' })}
              </NavLink>
            )}
            </div>
            </div>
          </div>
        </header>
      )}

        {/* Page Content */}
        <main className="app-main" id="main-content" tabIndex={-1}>
          <ErrorBoundary>
            <Suspense fallback={<div role="status" aria-busy="true" aria-label="Loading page" className="mx-auto max-w-md p-6"><div className="h-8 w-1/2 rounded bg-slate-100 animate-pulse mb-4" /><div className="h-12 rounded-xl bg-slate-100 animate-pulse mb-3" /><div className="h-12 rounded-xl bg-slate-100 animate-pulse" /><span className="sr-only">Loading page…</span></div>}>
              <Routes>
              <Route path="/" element={<Homepage />} />
              <Route path="/events" element={<AttendeeLayout><EventBrowsePage /></AttendeeLayout>} />
            <Route path="/events/calendar" element={<AttendeeLayout><EventCalendarPage /></AttendeeLayout>} />
            <Route path="/events/calendar/day/:date" element={<CalendarDayRedirect />} />
            <Route path="/cart" element={<AttendeeLayout><CartPage /></AttendeeLayout>} />
            <Route path="/checkout" element={<ProtectedRoute><AttendeeLayout><CheckoutPage /></AttendeeLayout></ProtectedRoute>} />
            <Route path="/checkout/callback" element={<ProtectedRoute><AttendeeLayout><CheckoutCallbackPage /></AttendeeLayout></ProtectedRoute>} />
            <Route path="/order/:orderId/confirmation" element={<ProtectedRoute><AttendeeLayout><OrderConfirmationPage /></AttendeeLayout></ProtectedRoute>} />
            <Route path="/my-tickets" element={<ProtectedRoute unauthenticatedToast={true}><AttendeeLayout><MyTicketsLayout /></AttendeeLayout></ProtectedRoute>}>
              <Route index element={<UserTicketsDashboardPage />} />
              <Route path="status" element={<TicketStatusPage />} />
              <Route path=":ticketId" element={<TicketDetailPage />} />
              <Route path=":ticketId/status" element={<TicketStatusPage />} />
              <Route path=":ticketId/delivery" element={<DeliveryStatusPage />} />
              <Route path=":ticketId/refund-request" element={<UserRefundRequestPage />} />
              <Route path=":ticketId/refund-status" element={<UserRefundStatusPage />} />
            </Route>
              <Route path="/admin" element={<ProtectedRoute requiredRole="admin" unauthenticatedToast={false}><AdminLayout /></ProtectedRoute>}>
                <Route index element={<AdminDashboardPage />} />
                {/* Alias: external/bookmarked links use /admin/dashboard */}
                <Route path="dashboard" element={<AdminDashboardPage />} />
                <Route path="users" element={<AdminUserManagementPage />} />
                <Route path="organizers" element={<AdminOrganizersPage />} />
                <Route path="events" element={<AdminEventModerationPage />} />
                <Route path="roles" element={<AdminRoleManagementPage />} />
                <Route path="approvals" element={<AdminApprovalsPage />} />
                <Route path="fraud/dashboard" element={<FraudDetectionDashboardPage />} />
                <Route path="delivery/dashboard" element={<AdminDeliveryDashboardPage />} />
                <Route path="analytics" element={<AdminAnalyticsPage />} />
                <Route path="compliance/audit-logs" element={<AuditLogsViewerPage />} />
                <Route path="compliance/reports" element={<ComplianceReportsPage />} />
                <Route path="settings/*" element={<AdminSettingsPage />} />
                <Route path="settlements/dashboard" element={<AdminSettlementDashboardPage />} />
                <Route path="settlements/:settlementId" element={<AdminSettlementDashboardPage />} />
                <Route path="payouts" element={<AdminSettlementDashboardPage />} />
                <Route path="payouts/dashboard" element={<AdminSettlementDashboardPage />} />
                <Route path="payments" element={<AdminPaymentReconciliationPage />} />
                <Route path="payments/reconciliation" element={<AdminPaymentReconciliationPage />} />
                <Route path="refunds" element={<AdminRefundDashboardPage />} />
                <Route path="refunds/dashboard" element={<AdminRefundDashboardPage />} />
                {/* Admin bell: inbox inside admin chrome, never attendee shell */}
                <Route path="notifications" element={<NotificationsInboxPage />} />
                {/* Admin-scoped 404: stays inside AdminLayout */}
                <Route path="*" element={<AdminNotFoundPage />} />
              </Route>
             <Route path="/settings" element={<ProtectedRoute><AttendeeLayout><SettingsLayout /></AttendeeLayout></ProtectedRoute>}>
               <Route index element={<Navigate to="/settings/account" replace />} />
               <Route path="account" element={<AccountSettingsPage />} />
               <Route path="notifications" element={<NotificationPreferencesPage />} />
               <Route path="permissions" element={<UserPermissionsPage />} />
               {/* Delivery preferences render the unified email+push page in
                   place (PRD 122/127): the deep link keeps its URL and the
                   Settings nav active state instead of redirecting away. */}
               <Route path="delivery-preferences" element={<NotificationPreferencesPage />} />
               <Route path="delivery-settings" element={<DeliverySettingsPage />} />
               <Route path="accessibility" element={<AccessibilitySettingsPage />} />
               <Route path="language" element={<LanguagePreferencePage />} />
               <Route path="device-localization" element={<DeviceLocalizationSyncPage />} />
               <Route path="offline-sync" element={<OfflineSyncSettingsPage />} />
               <Route path="payment-methods" element={<PaymentMethodsPage />} />
               <Route path="*" element={<SettingsNotFoundPage />} />
             </Route>
            <Route path="/events/category/:categoryId" element={<AttendeeLayout><CategoryBrowsePage /></AttendeeLayout>} />
            <Route path="/events/:eventId" element={<AttendeeLayout><EventDetailPage /></AttendeeLayout>} />
            <Route path="/analytics" element={<ProtectedRoute requiredRoles={['organizer', 'admin']}><AnalyticsRedirectPage /></ProtectedRoute>} />
            <Route path="/analytics/:eventId" element={<ProtectedRoute requiredRoles={['organizer', 'admin']}><AnalyticsRedirectPage /></ProtectedRoute>} />
            <Route path="/organizer/analytics/compare" element={<ProtectedRoute requiredRole="organizer"><AnalyticsComparisonPage /></ProtectedRoute>} />
            <Route path="/dashboard" element={<ProtectedRoute><AttendeeLayout><UserDashboardPage /></AttendeeLayout></ProtectedRoute>} />
            {/* Onboarding lives under /dashboard/ (not /organizer/) so the
                post-login return path survives safeRedirectPath for
                non-organizers; guests are sent to login with return here. */}
            <Route path="/dashboard/become-organizer" element={<ProtectedRoute><AttendeeLayout><BecomeOrganizerPage /></AttendeeLayout></ProtectedRoute>} />
            <Route path="/organizer/verification" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access verification." />}><AttendeeLayout><OrganizerVerificationPage /></AttendeeLayout></ProtectedRoute>} />
            <Route path="/dashboard/organizer" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access the organizer dashboard." />}><DashboardLayout /></ProtectedRoute>}>
              <Route index element={<OrganizerDashboardPage />} />
              <Route path="notifications" element={<NotificationsInboxPage />} />
            </Route>
            <Route path="/organizer/payouts" element={<ProtectedRoute requiredRole="organizer"><OrganizerPayoutDashboardPage /></ProtectedRoute>} />
            <Route path="/organizer/payouts/:payoutId" element={<ProtectedRoute requiredRole="organizer"><OrganizerPayoutDashboardPage /></ProtectedRoute>} />
            <Route
              path="/organizer/settings"
              element={
                <ProtectedRoute
                  requiredRole="organizer"
                  deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access organizer settings." />}
                >
                  <OrganizerSettingsLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<OrganizerSettingsPage />} />
              <Route path="payments" element={<OrganizerPaymentSettingsPage />} />
              <Route path="*" element={<Navigate to="/organizer/settings" replace />} />
            </Route>
            <Route path="/offline-tickets" element={<ProtectedRoute><OfflineTicketsPage /></ProtectedRoute>} />
            {/* PRD 268 alias: canonical page lives under settings */}
            <Route path="/offline-sync-settings" element={<ProtectedRoute><OfflineSyncSettingsRedirect /></ProtectedRoute>} />
            <Route path="/developer" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access the developer portal." />}><DeveloperPortalPage /></ProtectedRoute>} />
            <Route path="/organizer/events" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can manage events." />}><OrganizerEventListPage /></ProtectedRoute>} />
            <Route path="/organizer/events/create" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can manage events." />}><EventCreatePage /></ProtectedRoute>} />
            <Route path="/organizer/events/:eventId" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can manage events." />}><OrganizerEventLayout /></ProtectedRoute>}>
              <Route index element={<OrganizerEventOverviewPage />} />
              <Route path="edit" element={<EventEditPage />} />
              <Route path="inventory" element={<TicketInventoryDashboardPage />} />
              <Route path="inventory/adjust" element={<TicketInventoryDashboardPage initialAdjustOpen />} />
              <Route path="ticketing" element={<TicketTierManagementPage />} />
              <Route path="ticketing/tier/:tierId/edit" element={<TicketTierManagementPage />} />
              <Route path="pricing" element={<EventPricingConfigPage />}>
                <Route path="preview" element={<PricingPreviewPage />} />
              </Route>
              <Route path="analytics" element={<SalesAnalyticsDashboardPage />} />
              <Route path="analytics/detailed" element={<DetailedAnalyticsPage />} />
              <Route path="*" element={<OrganizerEventCatchAllRedirect />} />
            </Route>
            <Route path="/o/:organizerId" element={<OrganizerPublicProfilePage />} />
            <Route path="/organizer/:organizerId" element={<OrganizerProfileCompatRedirect />} />
            {/* Attendee profile lives in settings; /profile is the short link for every user */}
            <Route path="/profile" element={<ProtectedRoute><Navigate to="/settings/account" replace /></ProtectedRoute>} />
            <Route path="/verify-email" element={<EmailVerifyPage />} />
            <Route path="/my/profile" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access their organizer profile." />}><MyOrganizerProfilePage /></ProtectedRoute>} />
            <Route path="/organizer/profile" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access their organizer profile." />}><OrganizerProfileNotSetUpPage /></ProtectedRoute>} />
            <Route path="/organizer/profile/edit" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can edit an organizer profile." />}><OrganizerProfileEditPage /></ProtectedRoute>} />
            <Route path="/organizer/profile/settings" element={<ProtectedRoute requiredRole="organizer" deniedPage={<AccessDeniedPage title="Access Denied" message="Only organizers can access organizer profile settings." />}><OrganizerProfileSettingsPage /></ProtectedRoute>} />
            <Route path="/notifications" element={<ProtectedRoute><AttendeeLayout><NotificationsInboxPage /></AttendeeLayout></ProtectedRoute>} />
            <Route path="/favorites" element={<ProtectedRoute><AttendeeLayout><FavoritesPage /></AttendeeLayout></ProtectedRoute>} />
            <Route path="/venue/events" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><VenueStaffEventsPage /></ProtectedRoute>} />
            <Route path="/venue/dashboard" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><VenueStaffDashboardPage /></ProtectedRoute>} />
            <Route path="/venue/check-in" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><VenueCheckInRedirect /></ProtectedRoute>} />
            <Route path="/venue/check-in/:eventId" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><VenueCheckInRedirect /></ProtectedRoute>} />
            <Route path="/check-in" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><CheckInDashboardPage /></ProtectedRoute>} />
            <Route path="/check-in/search" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><CheckInSearchPage /></ProtectedRoute>} />
            <Route path="/check-in/stats" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><CheckInStatsPage /></ProtectedRoute>} />
            <Route path="/check-in/export" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><CheckInExportPage /></ProtectedRoute>} />
            <Route path="/check-in/history" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><CheckInHistoryPage /></ProtectedRoute>} />
            <Route path="/check-in/bulk" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><BulkCheckInPage /></ProtectedRoute>} />
            {/* PRD 206 param forms: /check-in/:eventId[/bulk] */}
            <Route path="/check-in/:eventId/bulk" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><BulkCheckInPage /></ProtectedRoute>} />
            <Route path="/check-in/:eventId" element={<ProtectedRoute requiredRoles={['venue_staff', 'organizer', 'admin']}><CheckInEventRedirect /></ProtectedRoute>} />
            <Route path="/venue-scan" element={<Navigate to="/venue/events" replace />} />
            <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
            <Route path="/register" element={<PublicRoute><RegisterPage /></PublicRoute>} />
            <Route path="/admin-register" element={<PublicRoute><AdminRegisterPage /></PublicRoute>} />
            <Route path="/admin/register" element={<PublicRoute><AdminRegisterPage /></PublicRoute>} />
            <Route path="/forgot-password" element={<PublicRoute><ForgotPasswordPage /></PublicRoute>} />
            <Route path="/reset-password" element={<PublicRoute><ResetPasswordPage /></PublicRoute>} />
            <Route path="/access-denied" element={<AccessDeniedPage />} />
            <Route path="/trust" element={<TrustSafetyPage />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="/contact" element={<ContactPage />} />
             <Route path="/help" element={<HelpPage />} />
              <Route path="/refund-policy" element={<RefundPolicyPage />} />
              <Route path="/terms" element={<TermsPage />} />
              {import.meta.env.DEV && <Route path="/auth-components" element={<ComponentTestPage />} />}
              {import.meta.env.DEV && (
                <Route path="/discovery-components" element={<DiscoveryComponentsGallery />} />
              )}
              {import.meta.env.DEV && (
                <Route path="/dashboard-components" element={<DashboardComponentsGallery />} />
              )}
              {import.meta.env.DEV && (
                <Route
                  path="/calendar-components"
                  element={<CalendarComponentsGallery />}
                />
              )}
              {import.meta.env.DEV && (
                <Route
                  path="/checkout-components"
                  element={<CheckoutComponentsGallery />}
                />
              )}
              {import.meta.env.DEV && (
                <Route
                  path="/event-components"
                  element={<EventComponentsGallery />}
                />
              )}
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </>
  );
}


export default App;
