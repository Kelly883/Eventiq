import React, { useCallback, useEffect, useState } from 'react';
import { showToast } from '../../../lib/api';
import EnablePushButton from '../../push-notifications/components/EnablePushButton';
import NotificationToggle from '../../push-notifications/components/NotificationToggle';
import { Link } from 'react-router-dom';
import {
  extractErrorMessage,
  fetchNotificationPreferences,
  fetchProfile,
  updateNotificationPreferences,
  type NotificationPreferences,
  type UserProfile,
} from '../services/accountApi';

/**
 * Unified email + push notification preferences against the canonical
 * GET/PATCH /users/me/notification-preferences contract (snake_case).
 *
 * This replaces the old split sections, where the email toggles used a
 * raw fetch with no bearer token/base URL and never checked r.ok (so
 * failures looked like success), and the push toggles sent camelCase
 * keys the backend did not recognise. Server state is the source of
 * truth: toggles apply optimistically and roll back with an error
 * toast when the PATCH fails.
 */

interface PreferenceRow {
  key: keyof NotificationPreferences;
  label: string;
  description: string;
}

const EMAIL_ROWS: PreferenceRow[] = [
  {
    key: 'email_ticket_updates',
    label: 'Ticket updates',
    description: 'Order confirmations, ticket delivery, and check-in alerts by email.',
  },
  {
    key: 'email_event_reminders',
    label: 'Event reminders',
    description: 'Reminders leading up to events you have tickets for.',
  },
  {
    key: 'email_marketing',
    label: 'Offers and recommendations',
    description: 'Occasional promotional offers and events based on your interests.',
  },
];

const PUSH_ROWS: PreferenceRow[] = [
  {
    key: 'push_ticket_updates',
    label: 'Ticket Confirmations',
    description: 'Order confirmations and ticket delivery as push notifications.',
  },
  {
    key: 'push_event_reminders',
    label: 'Event Reminders',
    description: 'Push reminders leading up to events you have tickets for.',
  },
  {
    key: 'push_checkin_alerts',
    label: 'Check-in Alerts',
    description: 'Push alert when your ticket is checked in at the venue.',
  },
  {
    key: 'push_marketing',
    label: 'Promotional Messages',
    description: 'Occasional promotional push notifications.',
  },
];

const NotificationPreferencesPage: React.FC = () => {
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<keyof NotificationPreferences | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileState, setProfileState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [saveError, setSaveError] = useState<{ key: keyof NotificationPreferences; value: boolean; message: string } | null>(null);
  const [permissionWarning, setPermissionWarning] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setPreferences(await fetchNotificationPreferences());
    } catch (error) {
      setLoadError(
        extractErrorMessage(error, 'Could not load your notification preferences.'),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  // Delivery-method recipients/verification come from the real
  // profile; a profile failure must not hide the preferences, but it
  // also must not leave the email row stuck on "Loading…" forever.
  const loadProfile = useCallback(async () => {
    setProfileState('loading');
    try {
      setProfile(await fetchProfile());
      setProfileState('loaded');
    } catch {
      setProfile(null);
      setProfileState('error');
    }
  }, []);

  useEffect(() => {
    void load();
    void loadProfile();
  }, [load, loadProfile]);

  const handleToggle = async (key: keyof NotificationPreferences, value: boolean) => {
    if (!preferences || savingKey) return;
    // PRD 208/263: first master enable asks the browser for permission.
    // If permission is denied (now or previously), the preference is
    // NOT saved as enabled — an "on" toggle that can never deliver on
    // this device would mislead the user. They can allow notifications
    // in browser settings and toggle again.
    if (key === 'push_notifications_enabled' && value
      && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          setPermissionWarning('Browser notifications are not allowed for EventIQ on this device, so push notifications stay off. Allow notifications for this site, then turn this on again.');
          return;
        }
        setPermissionWarning(null);
      } catch { /* permission API unavailable; EnablePushButton covers token setup */ }
    } else if (key === 'push_notifications_enabled' && value
      && typeof Notification !== 'undefined' && Notification.permission === 'denied') {
      setPermissionWarning('Browser notifications are blocked for EventIQ on this device, so push notifications stay off. Allow notifications for this site in browser settings, then turn this on again.');
      return;
    }
    const previous = preferences;
    setSaveError(null);
    setPreferences({ ...previous, [key]: value });
    setSavingKey(key);
    try {
      const echoed = await updateNotificationPreferences({ [key]: value });
      // Server echo wins for any key it returns.
      setPreferences((current) => (current ? { ...current, ...echoed } : current));
      showToast('Preferences saved', 'Your delivery preferences have been updated.', 'success');
    } catch (error) {
      // Roll back — a failed save must never look like a saved toggle.
      setPreferences(previous);
      setSaveError({ key, value, message: extractErrorMessage(error, 'Your change was not saved. Please try again.') });
      showToast(
        'Could not save preference',
        extractErrorMessage(error, 'Your change was not saved. Please try again.'),
        'error',
      );
    } finally {
      setSavingKey(null);
    }
  };

  const renderSaveError = (section: 'email' | 'push') => {
    if (!saveError) return null;
    const owner = saveError.key.startsWith('email_') ? 'email' : 'push';
    if (owner !== section) return null;
    return (
      <p role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
        {saveError.message}{' '}
        <button
          type="button"
          className="inline-flex min-h-[44px] items-center font-semibold underline"
          onClick={() => void handleToggle(saveError.key, saveError.value)}
        >
          Retry
        </button>
      </p>
    );
  };

  const renderRows = (rows: PreferenceRow[], disabled = false) => (
    <div className="divide-y divide-slate-100">
      {rows.map((row) => (
        <NotificationToggle
          key={row.key}
          label={row.label}
          description={savingKey === row.key ? 'Saving…' : row.description}
          checked={Boolean(preferences?.[row.key])}
          disabled={disabled || savingKey !== null}
          onChange={(value) => void handleToggle(row.key, value)}
        />
      ))}
    </div>
  );

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <p className="text-sm text-slate-500">Loading notification preferences…</p>
        <div className="h-24 rounded-xl bg-slate-100 animate-pulse" aria-hidden="true" />
        <div className="h-24 rounded-xl bg-slate-100 animate-pulse" aria-hidden="true" />
      </div>
    );
  }

  if (loadError || !preferences) {
    return (
      <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700" role="alert">
        {loadError ?? 'Could not load your notification preferences.'}{' '}
        <button
          type="button"
          className="inline-flex min-h-[44px] items-center font-semibold underline"
          onClick={() => void load()}
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-slate-500">
        Choose how EventIQ contacts you. Changes save immediately.
        {savingKey && <span className="ml-2 text-indigo-600 font-medium">Saving…</span>}
      </p>

      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm" aria-label="Delivery methods">
        <h2 className="text-lg font-semibold text-slate-800">Delivery methods</h2>
        <p className="text-sm text-slate-500 mt-1">
          Tickets are delivered immediately after purchase to the methods below.
          Delivery confirmation and event reminders follow the toggles on this page.
        </p>
        <ul className="mt-4 divide-y divide-slate-100 text-sm">
          <li className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span className="min-w-0">
              <span className="font-medium text-slate-800">Email</span>
              {profileState === 'error' ? (
                <span className="block text-red-700">
                  Could not load your email address.{' '}
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center font-semibold underline"
                    onClick={() => void loadProfile()}
                  >
                    Retry
                  </button>
                </span>
              ) : (
                <span className="block break-all text-slate-500">
                  {profile?.email || 'Loading…'}
                </span>
              )}
            </span>
            {profile && (
              profile.email_verified_at
                ? <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800">Verified</span>
                : <span className="max-w-full rounded-2xl bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 sm:rounded-full">Unverified — check your email for a verification link</span>
            )}
          </li>
          <li className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span>
              <span className="font-medium text-slate-800">SMS</span>
              <span className="block text-slate-500">
                {profileState === 'error'
                  ? 'Could not load your phone number.'
                  : profileState === 'loading'
                    ? 'Loading…'
                    : profile?.phone || 'No phone number on file'}
              </span>
            </span>
            <Link to="/settings/account" className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">
              {profile?.phone ? 'Change phone' : 'Add phone'}
            </Link>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span>
              <span className="font-medium text-slate-800">Dashboard</span>
              <span className="block text-slate-500">Tickets are always available in My Tickets.</span>
            </span>
            <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">View tickets</Link>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-2 py-3">
            <span>
              <span className="font-medium text-slate-800">Language</span>
              <span className="block text-slate-500">Language for delivery messages and the app.</span>
            </span>
            <Link to="/settings/language" className="inline-flex min-h-[44px] items-center text-sm font-medium text-indigo-600 hover:text-indigo-800">Change language</Link>
          </li>
        </ul>
      </section>

      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-800">Email notifications</h2>
        {renderRows(EMAIL_ROWS)}
        {renderSaveError('email')}
      </section>

      <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-slate-800">Push notifications</h2>
        <p className="text-sm text-slate-500 mt-1">
          Delivered to devices where you have allowed notifications for EventIQ.
        </p>
        <div className="mt-4">
          <EnablePushButton />
        </div>
        <div className="divide-y divide-slate-100">
          <NotificationToggle
            label="Enable Push Notifications"
            description={savingKey === 'push_notifications_enabled' ? 'Saving…' : 'Master switch for all push notifications on your account.'}
            checked={Boolean(preferences.push_notifications_enabled)}
            disabled={savingKey !== null}
            onChange={(value) => void handleToggle('push_notifications_enabled', value)}
          />
        </div>
        {permissionWarning && (
          <p role="alert" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{permissionWarning}</p>
        )}
        {renderRows(PUSH_ROWS, !preferences.push_notifications_enabled)}
        {renderSaveError('push')}
      </section>
    </div>
  );
};

export default NotificationPreferencesPage;
