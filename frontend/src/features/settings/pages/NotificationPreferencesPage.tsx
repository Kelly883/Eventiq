import React, { useCallback, useEffect, useState } from 'react';
import { showToast } from '../../../lib/api';
import EnablePushButton from '../../push-notifications/components/EnablePushButton';
import {
  extractErrorMessage,
  fetchNotificationPreferences,
  updateNotificationPreferences,
  type NotificationPreferences,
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

const Toggle = ({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label: string;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 ${
      checked ? 'bg-indigo-600' : 'bg-slate-200'
    } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
  >
    <span
      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-5' : 'translate-x-0'
      }`}
    />
  </button>
);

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
    label: 'Ticket updates',
    description: 'Order confirmations, ticket delivery, and check-in alerts as push notifications.',
  },
  {
    key: 'push_event_reminders',
    label: 'Event reminders',
    description: 'Push reminders leading up to events you have tickets for.',
  },
  {
    key: 'push_marketing',
    label: 'Offers and recommendations',
    description: 'Occasional promotional push notifications.',
  },
];

const NotificationPreferencesPage: React.FC = () => {
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<keyof NotificationPreferences | null>(null);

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

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggle = async (key: keyof NotificationPreferences, value: boolean) => {
    if (!preferences || savingKey) return;
    const previous = preferences;
    setPreferences({ ...previous, [key]: value });
    setSavingKey(key);
    try {
      const echoed = await updateNotificationPreferences({ [key]: value });
      // Server echo wins for any key it returns.
      setPreferences((current) => (current ? { ...current, ...echoed } : current));
    } catch (error) {
      // Roll back — a failed save must never look like a saved toggle.
      setPreferences(previous);
      showToast(
        'Could not save preference',
        extractErrorMessage(error, 'Your change was not saved. Please try again.'),
        'error',
      );
    } finally {
      setSavingKey(null);
    }
  };

  const renderRows = (rows: PreferenceRow[]) => (
    <div className="divide-y divide-slate-100">
      {rows.map((row) => (
        <div key={row.key} className="flex items-start justify-between gap-4 py-4">
          <div>
            <div className="text-sm font-medium text-slate-800">{row.label}</div>
            <div className="text-xs mt-0.5 text-slate-500">{row.description}</div>
          </div>
          <Toggle
            label={row.label}
            checked={Boolean(preferences?.[row.key])}
            disabled={savingKey !== null}
            onChange={(value) => void handleToggle(row.key, value)}
          />
        </div>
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
        <button type="button" className="underline font-semibold" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-slate-900">Notifications</h2>
        <p className="text-sm text-slate-500 mt-1">
          Choose how Eventiq contacts you. Changes save immediately.
          {savingKey && <span className="ml-2 text-indigo-600 font-medium">Saving…</span>}
        </p>
      </div>

      <section className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
        <h3 className="text-lg font-semibold text-slate-800">Email notifications</h3>
        {renderRows(EMAIL_ROWS)}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
        <h3 className="text-lg font-semibold text-slate-800">Push notifications</h3>
        <p className="text-sm text-slate-500 mt-1">
          Delivered to devices where you have allowed notifications for Eventiq.
        </p>
        <div className="mt-4">
          <EnablePushButton />
        </div>
        {renderRows(PUSH_ROWS)}
      </section>
    </div>
  );
};

export default NotificationPreferencesPage;
