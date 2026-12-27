import React, { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthContext } from '../../auth/context/AuthContext';

// Settings sections. Every item here is a real route under /settings —
// this nav used to be defined but never rendered, leaving every
// subpage reachable only by direct URL.
export const settingsNavItems = [
  { to: '/settings/account', labelKey: 'settings.account', label: 'Account', descriptionKey: 'settings.accountDescription', description: 'Profile, email, password, sessions and data' },
  { to: '/settings/notifications', labelKey: 'settings.notifications', label: 'Notifications', descriptionKey: 'settings.notificationsDescription', description: 'Email and push notification preferences' },
  { to: '/settings/delivery-settings', labelKey: 'settings.deliveryPreferences', label: 'Delivery Settings', descriptionKey: 'settings.deliveryDescription', description: 'How and when tickets are delivered to you' },
  { to: '/settings/accessibility', labelKey: 'settings.accessibility', label: 'Accessibility', descriptionKey: 'settings.accessibilityDescription', description: 'Accessibility preferences' },
  { to: '/settings/language', labelKey: 'settings.language', label: 'Language & region', descriptionKey: 'settings.languageDescription', description: 'Language, date and time formats' },
  { to: '/settings/payment-methods', labelKey: 'settings.paymentMethods', label: 'Payment Methods', descriptionKey: 'settings.paymentMethodsDescription', description: 'Saved cards and payment preferences' },
  { to: '/settings/permissions', labelKey: 'settings.permissions', label: 'Permissions', descriptionKey: 'settings.permissionsDescription', description: 'View and request access roles' },
  { to: '/settings/offline-sync', labelKey: 'settings.offlineTickets', label: 'Offline Tickets', descriptionKey: 'settings.offlineTicketsDescription', description: 'Cached tickets and offline sync for this device' },
  { to: '/settings/device-localization', labelKey: 'settings.deviceSync', label: 'Device Sync', descriptionKey: 'settings.deviceSyncDescription', description: 'Offline ticket sync and device token' },
];

const SettingsLayout = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const navRef = useRef(null);
  const { user, logout } = useAuthContext();

  // On mobile the sections are a horizontal scroll row; later items
  // (e.g. Device Sync) start off-screen. Bring the active item into
  // view on mount and on every route change.
  useEffect(() => {
    const active = navRef.current?.querySelector('a[aria-current="page"]');
    active?.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  }, [location.pathname]);

  const handleSignOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  // Compact identity header: initials avatar + real name/email from
  // the auth user (nothing invented when either is absent). This
  // replaces the old big title + email-in-subtitle block that stacked
  // on top of every subpage's own heading.
  const initials = user?.name
    ? user.name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0).toUpperCase())
        .join('')
    : user?.email
      ? user.email.trim().charAt(0).toUpperCase()
      : null;

  return (
    <div className="overflow-x-clip p-4 pb-24 sm:p-6 sm:pb-24 md:p-10 md:pb-10">
      <div className="mx-auto max-w-7xl">
        <section className="mb-6 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-5 text-white shadow-lg shadow-indigo-200 md:mb-8 sm:p-6">
          <div className="flex items-center gap-4">
            {initials && (
              <span
                aria-hidden="true"
                className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl bg-white/20 text-lg font-extrabold backdrop-blur-sm"
              >
                {initials}
              </span>
            )}
            <div className="min-w-0">
              <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
                {t('settings.title', { defaultValue: 'Settings' })}
              </h1>
              {user?.name && <p className="mt-0.5 break-words text-sm font-semibold">{user.name}</p>}
              {user?.email ? (
                <p className="break-all text-sm text-white/85">{user.email}</p>
              ) : (
                <p className="mt-0.5 text-sm text-white/85">
                  {t('settings.subtitle', {
                    defaultValue: 'Manage your account settings and preferences.',
                  })}
                </p>
              )}
            </div>
          </div>
        </section>

        <div className="flex flex-col md:flex-row gap-6 md:gap-8 items-start">
          <nav
            ref={navRef}
            aria-label={t('settings.title', { defaultValue: 'Settings' })}
            className="w-full md:w-64 flex-shrink-0 md:sticky md:top-6"
          >
            <ul className="flex md:flex-col gap-1 overflow-x-auto md:overflow-visible pb-2 md:pb-0 -mx-1 px-1">
              {settingsNavItems.map((item) => (
                <li key={item.to} className="flex-shrink-0 md:flex-shrink">
                  <NavLink
                    to={item.to}
                    className={({ isActive }) =>
                      `flex min-h-[44px] flex-col justify-center whitespace-nowrap md:whitespace-normal rounded-lg px-3 py-2 text-sm font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                        isActive
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`
                    }
                  >
                    {t(item.labelKey, { defaultValue: item.label })}
                    <span className="hidden md:block text-xs font-normal opacity-75">
                      {t(item.descriptionKey, { defaultValue: item.description })}
                    </span>
                  </NavLink>
                </li>
              ))}
            </ul>
            <div className="mt-4 hidden md:flex flex-col gap-1 border-t border-slate-200 pt-4">
              <Link
                to="/dashboard"
                className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                {t('nav.dashboard', { defaultValue: 'Dashboard' })}
              </Link>
              <button
                type="button"
                onClick={handleSignOut}
                className="flex min-h-[44px] items-center rounded-lg px-3 py-2 text-left text-sm font-medium text-red-600 hover:bg-red-50"
              >
                {t('common.logout', { defaultValue: 'Sign out' })}
              </button>
            </div>
            {/* Mobile sign-out (the sidebar block above is desktop-only) */}
            <button
              type="button"
              onClick={handleSignOut}
              className="mt-2 flex min-h-[44px] items-center md:hidden rounded-lg px-3 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
            >
              {t('common.logout', { defaultValue: 'Sign out' })}
            </button>
          </nav>

          <main className="flex-1 min-w-0 w-full">
            {/* PRD step 133: explicit way back to the settings menu
                (browser back alone dead-ends on a deep link opened in
                a fresh tab). Shown on every subpage — it used to
                appear on only some sections, which read as a bug. */}
            {location.pathname.startsWith('/settings/') && (
              <Link
                to="/settings"
                className="mb-4 inline-flex min-h-[44px] items-center rounded-lg px-3 py-2 text-sm font-medium text-indigo-700 hover:bg-indigo-50 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                ← {t('settings.backToSettings', { defaultValue: 'Back to Settings' })}
              </Link>
            )}
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
};

export default SettingsLayout;
