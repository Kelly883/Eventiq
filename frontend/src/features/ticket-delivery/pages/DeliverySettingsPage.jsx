import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { showToast } from '../../../lib/api';
import { useDeliveryPreferences } from '../hooks/useDeliveryPreferences';

const METHODS = [
  { key: 'email_enabled', label: 'Email', description: 'Send tickets to your email address.' },
  { key: 'sms_enabled', label: 'SMS', description: 'Text ticket details to your phone.' },
  { key: 'dashboard_enabled', label: 'Dashboard', description: 'Keep tickets available in your account dashboard.' },
];
const METHOD_OPTIONS = [
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'SMS' },
  { value: 'dashboard', label: 'Dashboard' },
];
const TIMING_OPTIONS = [
  { value: 'immediate', label: 'Immediately after purchase' },
  { value: 'scheduled_24h_before', label: '24 hours before the event' },
  { value: 'scheduled_1h_before', label: '1 hour before the event' },
];
const LANGUAGE_OPTIONS = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
  { value: 'pt', label: 'Português' },
  { value: 'zh', label: '中文' },
  { value: 'ja', label: '日本語' },
  { value: 'ar', label: 'العربية' },
  { value: 'he', label: 'עברית' },
];
const NOTIFICATIONS = [
  { key: 'receive_confirmation', label: 'Delivery confirmations', description: 'Confirm when a ticket is delivered.' },
  { key: 'receive_reminders', label: 'Event reminders', description: 'Remind me before my events.' },
  { key: 'event_cancellations', label: 'Event cancellations', description: 'Tell me if an event is cancelled or rescheduled.' },
  { key: 'refund_confirmations', label: 'Refund confirmations', description: 'Confirm refund requests and outcomes.' },
  { key: 'promotional_offers', label: 'Promotional offers', description: 'Occasional offers and recommendations.' },
];

const Toggle = ({ id, label, description, checked, onChange, disabled }) => (
  <div className="flex items-center justify-between gap-4 py-3">
    <div>
      <label htmlFor={id} className="text-sm font-semibold text-slate-800">{label}</label>
      {description && <p className="text-xs text-slate-500">{description}</p>}
    </div>
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 ${checked ? 'bg-indigo-600' : 'bg-slate-300'} ${disabled ? 'opacity-50' : ''}`}
    >
      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
    </button>
  </div>
);

const Card = ({ title, description, children }) => (
  <section aria-label={title} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
    <h3 className="text-base font-bold text-slate-900">{title}</h3>
    {description && <p className="mt-1 text-xs text-slate-500">{description}</p>}
    <div className="mt-2 divide-y divide-slate-100">{children}</div>
  </section>
);

const VerificationBadge = ({ verified, label }) => {
  const { t } = useTranslation();
  return (
  <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${verified ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>
    {label}: {verified ? t('delivery.verified', { defaultValue: 'Verified' }) : t('delivery.unverified', { defaultValue: 'Unverified' })}
  </span>
  );
};

/**
 * PRD 203 DeliverySettingsPage — four cards (Methods, Timing,
 * Notifications, Backup) backed by GET/PATCH
 * /api/users/me/delivery-settings. Nothing here is local-only:
 * Save persists server-side and the response re-renders the form.
 */
const DeliverySettingsPage = () => {
  const { t } = useTranslation();
  // Step 230: all fetching/saving state lives in useDeliveryPreferences.
  const {
    settings, loading, saving, verifying, error, saved, codeSent, smsUnavailable,
    load, updateLocal: update, updatePreferences,
    requestEmailCode, confirmEmailCode, requestPhoneCode, confirmPhoneCode,
  } = useDeliveryPreferences();
  const [emailCode, setEmailCode] = React.useState('');
  const [phoneCode, setPhoneCode] = React.useState('');
  // PRD 313: mirror the server's 60s resend cooldown so the button
  // counts down instead of inviting a doomed click.
  const [cooldownUntil, setCooldownUntil] = React.useState({ email: 0, phone: 0 });
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const cooldownSeconds = (channel) => Math.max(0, Math.ceil((cooldownUntil[channel] - nowMs) / 1000));
  React.useEffect(() => {
    if (cooldownUntil.email <= Date.now() && cooldownUntil.phone <= Date.now()) return undefined;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [cooldownUntil]);

  // PRD 259: send/confirm verification codes; success toast +
  // badge update come from the server-confirmed settings.
  const sendCode = async (channel) => {
    try {
      const result = channel === 'email' ? await requestEmailCode() : await requestPhoneCode();
      if (result?.alreadyVerified) {
        showToast('Already verified', '', 'success');
      } else if (result?.sent) {
        setCooldownUntil((prev) => ({ ...prev, [channel]: Date.now() + 60000 }));
        setNowMs(Date.now());
        showToast('Verification code sent',
          channel === 'email' ? 'Check your delivery email inbox.' : 'Check your text messages.', 'success');
      } else if (result?.actionRequired === 'sms-verification-unavailable') {
        showToast('SMS verification unavailable', 'No SMS provider is configured yet.', 'error');
      }
    } catch { /* hook surfaces the error */ }
  };
  const confirmCode = async (channel) => {
    try {
      if (channel === 'email') { await confirmEmailCode(emailCode); setEmailCode(''); }
      else { await confirmPhoneCode(phoneCode); setPhoneCode(''); }
      showToast('Verified!',
        channel === 'email' ? 'Your delivery email is now verified.' : 'Your phone number is now verified.',
        'success');
    } catch { /* hook surfaces the error */ }
  };

  // Save gating mirrors the backend contract (DeliverySettingsController):
  // at least one method enabled, email_address empty-or-valid,
  // phone_number empty-or-E.164 (+ then 8-15 digits, first non-zero),
  // backup different from primary. Empty email/phone stay saveable
  // (both are nullable server-side), so clearing a field is not blocked.
  const deliveryValid = Boolean(settings)
    && (settings.email_enabled || settings.sms_enabled || settings.dashboard_enabled)
    && (!settings.email_address?.trim()
      || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.email_address.trim()))
    && (!settings.phone_number?.trim()
      || /^\+[1-9]\d{7,14}$/.test(settings.phone_number.trim()))
    && (!settings.backup_method || settings.backup_method !== settings.primary_method);

  const save = async (e) => {
    e.preventDefault();
    if (!settings || saving || !deliveryValid) return;
    try {
      await updatePreferences();
      showToast('Delivery settings saved', '', 'success');
    } catch { /* hook surfaces the error + rolls back */ }
  };

  if (loading) {
    return (
      <div className="space-y-4" role="status" aria-label="Loading delivery settings">
        <div className="h-8 w-56 animate-pulse rounded bg-slate-200" />
        <div className="h-48 animate-pulse rounded-xl bg-slate-100" />
        <div className="h-48 animate-pulse rounded-xl bg-slate-100" />
      </div>
    );
  }

  if (!settings) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-6" role="alert">
        <h2 className="text-xl font-bold text-slate-900">Delivery Settings</h2>
        <p className="mt-2 text-sm text-red-700">{error || 'Could not load delivery settings.'}</p>
        <button type="button" onClick={load}
          className="mt-4 rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-100">
          Retry
        </button>
      </div>
    );
  }

  const selectClass = 'min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';
  const inputClass = 'min-h-[44px] w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';

  return (
    <form onSubmit={save} className="space-y-6" aria-busy={saving}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">{t('delivery.title', { defaultValue: 'Delivery Settings' })}</h2>
          <p className="mt-1 text-sm text-slate-500">{t('delivery.subtitle', { defaultValue: 'Choose how and when your tickets are delivered.' })}</p>
          {saved && <p role="status" className="mt-1 text-sm font-medium text-emerald-700">Settings saved.</p>}
        </div>
        <button type="submit" disabled={saving || !deliveryValid}
          className="min-h-[44px] rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50">
          {saving ? t('delivery.saving', { defaultValue: 'Saving…' }) : t('delivery.saveSettings', { defaultValue: 'Save settings' })}
        </button>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700" role="alert">{error}</div>}

      <Card title={t('delivery.methods', { defaultValue: 'Delivery Methods' })} description="At least one method must stay enabled.">
        {METHODS.map((method) => (
          <Toggle key={method.key} id={`delivery-${method.key}`} label={method.label}
            description={method.description} checked={Boolean(settings[method.key])}
            disabled={saving} onChange={(value) => update({ [method.key]: value })} />
        ))}
        {!settings.email_enabled && !settings.sms_enabled && !settings.dashboard_enabled && (
          <p role="alert" className="py-2 text-sm text-red-600">
            Turn on at least one delivery method to save.
          </p>
        )}
        <div className="space-y-3 py-3">
          <div>
            <label htmlFor="delivery-email" className="text-sm font-semibold text-slate-800">Delivery email address</label>
            <input id="delivery-email" type="email" value={settings.email_address ?? ''}
              onChange={(e) => update({ email_address: e.target.value })}
              aria-invalid={Boolean(settings.email_address?.trim())
                && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.email_address.trim())}
              className={`${inputClass} mt-1`} autoComplete="email" />
            {settings.email_address?.trim()
              && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.email_address.trim()) && (
              <p role="alert" className="mt-1 text-sm text-red-600">Enter a valid email address, or clear the field.</p>
            )}
            <p className="mt-1"><VerificationBadge verified={Boolean(settings.email_verified)} label="Email" /></p>
            {!settings.email_verified && (
              <div className="mt-1 text-xs text-slate-500">
                <p>
                  This address is not verified. We can email a 6-digit code to it to
                  verify it for ticket delivery.
                  {settings.email_address === settings.account_email && (
                    <> It matches your account email. Verifying it here confirms this
                      address for ticket delivery; your account email itself is managed in{' '}
                      <Link to="/settings/account" className="font-medium text-indigo-600 underline">Account settings</Link>.</>
                  )}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button type="button" disabled={verifying === 'email' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.email_address?.trim() ?? '') || cooldownSeconds('email') > 0}
                    onClick={() => sendCode('email')}
                    className="min-h-[44px] rounded-lg border border-indigo-300 bg-white px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50">
                    {verifying === 'email' ? 'Sending…'
                      : cooldownSeconds('email') > 0 ? `Resend code in ${cooldownSeconds('email')}s`
                      : codeSent.email ? 'Resend code' : 'Send verification code'}
                  </button>
                  {codeSent.email && (
                    <>
                      <label htmlFor="delivery-email-code" className="sr-only">Email verification code</label>
                      <input id="delivery-email-code" inputMode="numeric" autoComplete="one-time-code"
                        maxLength={6} value={emailCode} onChange={(e) => setEmailCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="6-digit code" className="min-h-[44px] w-32 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                      <button type="button" disabled={verifying === 'email' || emailCode.length !== 6}
                        onClick={() => confirmCode('email')}
                        className="min-h-[44px] rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                        Verify email
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
          <div>
            <label htmlFor="delivery-phone" className="text-sm font-semibold text-slate-800">Phone number for SMS</label>
            <input id="delivery-phone" type="tel" value={settings.phone_number ?? ''}
              onChange={(e) => update({ phone_number: e.target.value })}
              aria-invalid={Boolean(settings.phone_number?.trim())
                && !/^\+[1-9]\d{7,14}$/.test(settings.phone_number.trim())}
              placeholder="+2348012345678" className={`${inputClass} mt-1`} autoComplete="tel" />
            {settings.phone_number?.trim()
              && !/^\+[1-9]\d{7,14}$/.test(settings.phone_number.trim()) && (
              <p role="alert" className="mt-1 text-sm text-red-600">
                Use international format starting with + and your country code (for example
                +2348012345678), or clear the field.
              </p>
            )}
            <p className="mt-1"><VerificationBadge verified={Boolean(settings.phone_verified)} label="Phone" /></p>
            {!settings.phone_verified && settings.phone_number && (
              settings.sms_verification_available && !smsUnavailable ? (
                <div className="mt-1 text-xs text-slate-500">
                  <p>We can text a 6-digit code to this number to verify it for SMS delivery.</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button type="button" disabled={verifying === 'phone' || !/^\+[1-9]\d{7,14}$/.test(settings.phone_number?.trim() ?? '') || cooldownSeconds('phone') > 0}
                      onClick={() => sendCode('phone')}
                      className="min-h-[44px] rounded-lg border border-indigo-300 bg-white px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50 disabled:opacity-50">
                      {verifying === 'phone' ? 'Sending…'
                        : cooldownSeconds('phone') > 0 ? `Resend code in ${cooldownSeconds('phone')}s`
                        : codeSent.phone ? 'Resend code' : 'Send SMS code'}
                    </button>
                    {codeSent.phone && (
                      <>
                        <label htmlFor="delivery-phone-code" className="sr-only">Phone verification code</label>
                        <input id="delivery-phone-code" inputMode="numeric" autoComplete="one-time-code"
                          maxLength={6} value={phoneCode} onChange={(e) => setPhoneCode(e.target.value.replace(/\D/g, ''))}
                          placeholder="6-digit code" className="min-h-[44px] w-32 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
                        <button type="button" disabled={verifying === 'phone' || phoneCode.length !== 6}
                          onClick={() => confirmCode('phone')}
                          className="min-h-[44px] rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">
                          Verify phone
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <p className="mt-1 text-xs text-slate-500">
                  SMS verification is not available yet (no SMS provider is configured),
                  so this number stays unverified.
                </p>
              )
            )}
          </div>
          <div>
            <label htmlFor="delivery-language" className="text-sm font-semibold text-slate-800">Delivery language</label>
            <select id="delivery-language" value={settings.language_preference ?? 'en'}
              onChange={(e) => update({ language_preference: e.target.value })}
              className={`${selectClass} mt-1`}>
              {LANGUAGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>
      </Card>

      <Card title={t('delivery.timing', { defaultValue: 'Delivery Timing' })} description="When ticket delivery is sent after purchase.">
        <div className="py-3">
          <label htmlFor="delivery-timing" className="text-sm font-semibold text-slate-800">Send tickets</label>
          <select id="delivery-timing" value={settings.delivery_timing ?? 'immediate'}
            onChange={(e) => update({ delivery_timing: e.target.value })}
            className={`${selectClass} mt-1`}>
            {TIMING_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <p className="mt-1 text-xs text-slate-500">
            Scheduled delivery applies to the ticket email; your tickets are always
            available in the dashboard straight after purchase.
          </p>
        </div>
      </Card>

      <Card title={t('delivery.notifications', { defaultValue: 'Notifications' })} description="Which delivery-related messages you receive.">
        {NOTIFICATIONS.map((item) => (
          <Toggle key={item.key} id={`delivery-${item.key}`} label={item.label}
            description={item.description} checked={Boolean(settings[item.key])}
            disabled={saving} onChange={(value) => update({ [item.key]: value })} />
        ))}
      </Card>

      <Card title={t('delivery.backupMethod', { defaultValue: 'Backup Method' })} description="Used when your primary method is unavailable (for example, email delivery is turned off).">
        <div className="space-y-3 py-3">
          <div>
            <label htmlFor="delivery-primary" className="text-sm font-semibold text-slate-800">Primary method</label>
            <select id="delivery-primary" value={settings.primary_method ?? 'email'}
              onChange={(e) => update({
                primary_method: e.target.value,
                // Backup must differ from primary (backend 422 otherwise):
                // clear a colliding backup instead of hiding its option
                // while still submitting the stale value.
                ...(settings.backup_method === e.target.value ? { backup_method: null } : {}),
              })}
              className={`${selectClass} mt-1`}>
              {METHOD_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="delivery-backup" className="text-sm font-semibold text-slate-800">Backup method</label>
            <select id="delivery-backup" value={settings.backup_method ?? ''}
              onChange={(e) => update({ backup_method: e.target.value || null })}
              className={`${selectClass} mt-1`}>
              <option value="">No backup</option>
              {METHOD_OPTIONS.filter((o) => o.value !== settings.primary_method)
                .map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        </div>
      </Card>
    </form>
  );
};

export default DeliverySettingsPage;
