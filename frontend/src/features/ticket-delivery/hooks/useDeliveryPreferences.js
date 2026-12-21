import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../lib/api';
import { deliverySettingsErrorMessage } from '../utils/deliveryErrors';

/**
 * Step 230 delivery-preferences state layer. Owns the full settings
 * shape (email/SMS/dashboard toggles, addresses + verified flags,
 * primary/backup method, timing, confirmations/reminders, language)
 * backed by GET/PATCH /users/me/delivery-settings.
 *
 * updatePreferences(patch) sends ONLY the changed fields, applies
 * them optimistically, and rolls back on failure; saving/verifying
 * states are independent so one operation never blocks the form.
 *
 * Verify actions (PRD 259): real code flows against
 * POST /users/me/delivery-settings/{email,phone}-verification[/confirm].
 * Email codes go to the delivery address itself; phone codes only
 * exist when the backend reports an SMS provider configured —
 * otherwise requestPhoneCode() surfaces sms_not_configured honestly
 * and nothing is marked verified without a confirmed code.
 */
export function useDeliveryPreferences() {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(null); // 'email' | 'phone' | null
  const [codeSent, setCodeSent] = useState({ email: false, phone: false });
  const [smsUnavailable, setSmsUnavailable] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const settingsRef = useRef(null);
  settingsRef.current = settings;
  const savedRef = useRef(null); // last server-confirmed settings

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/users/me/delivery-settings');
      const data = res.data?.data ?? res.data;
      setSettings(data);
      savedRef.current = data;
      return data;
    } catch (err) {
      setError(deliverySettingsErrorMessage(err) ?? 'Could not load delivery settings.');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const updateLocal = useCallback((patch) => {
    setSaved(false);
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const updatePreferences = useCallback(async (patch) => {
    const previous = settingsRef.current;
    if (!previous || saving) return null;
    // No patch = save local edits; diff against last server state so
    // only changed fields are sent (step 230).
    const candidate = patch ?? previous;
    const baseline = savedRef.current ?? {};
    const changed = Object.fromEntries(
      Object.entries(candidate).filter(([key, value]) => baseline[key] !== value
        && key !== 'account_email' && key !== 'email_verified' && key !== 'phone_verified'
        && key !== 'sms_verification_available'),
    );
    if (!Object.keys(changed).length) return previous;
    setSettings({ ...previous, ...changed }); // optimistic
    setSaving(true);
    setError('');
    try {
      const res = await api.patch('/users/me/delivery-settings', changed);
      const data = res.data?.data ?? res.data;
      setSettings(data);
      savedRef.current = data;
      setSaved(true);
      return data;
    } catch (err) {
      setSettings(patch ? previous : settingsRef.current); // rollback optimistic patch
      setError(deliverySettingsErrorMessage(err) ?? 'Could not save delivery settings.');
      throw err;
    } finally {
      setSaving(false);
    }
  }, [saving]);

  const requestCode = useCallback(async (channel) => {
    setVerifying(channel);
    setError('');
    try {
      const current = settingsRef.current ?? {};
      const body = channel === 'email'
        ? { email_address: current.email_address ?? null }
        : { phone_number: current.phone_number ?? null };
      const res = await api.post(`/users/me/delivery-settings/${channel}-verification`, body);
      const data = res.data?.data ?? {};
      if (data.already_verified) {
        const fresh = await load();
        return { sent: false, verified: true, alreadyVerified: true, settings: fresh };
      }
      setCodeSent((prev) => ({ ...prev, [channel]: true }));
      // The request persisted the target unverified; refresh so the
      // form shows server state (and the unverified badge).
      await load();
      return { sent: true, verified: false, expiresInMinutes: data.expires_in_minutes ?? null };
    } catch (err) {
      if (channel === 'phone' && err?.response?.status === 501) {
        setSmsUnavailable(true);
        return { sent: false, verified: false, actionRequired: 'sms-verification-unavailable' };
      }
      setError(deliverySettingsErrorMessage(err) ?? 'Could not send a verification code.');
      throw err;
    } finally {
      setVerifying(null);
    }
  }, [load]);

  const confirmCode = useCallback(async (channel, code) => {
    setVerifying(channel);
    setError('');
    try {
      const res = await api.post(
        `/users/me/delivery-settings/${channel}-verification/confirm`,
        { code: String(code ?? '').trim() },
      );
      const data = res.data?.data ?? res.data;
      if (data && typeof data === 'object' && 'email_enabled' in data) {
        setSettings(data);
        savedRef.current = data;
      } else {
        await load();
      }
      setCodeSent((prev) => ({ ...prev, [channel]: false }));
      return { verified: true };
    } catch (err) {
      setError(deliverySettingsErrorMessage(err) ?? 'That code could not be verified.');
      throw err;
    } finally {
      setVerifying(null);
    }
  }, [load]);

  const requestEmailCode = useCallback(() => requestCode('email'), [requestCode]);
  const confirmEmailCode = useCallback((code) => confirmCode('email', code), [confirmCode]);
  const requestPhoneCode = useCallback(() => requestCode('phone'), [requestCode]);
  const confirmPhoneCode = useCallback((code) => confirmCode('phone', code), [confirmCode]);
  // Back-compat names: requesting a code is the verify action start.
  const verifyEmail = requestEmailCode;
  const verifyPhone = requestPhoneCode;

  return {
    settings, loading, saving, verifying, error, saved, codeSent, smsUnavailable,
    load, updateLocal, updatePreferences, verifyEmail, verifyPhone,
    requestEmailCode, confirmEmailCode, requestPhoneCode, confirmPhoneCode,
    // Step 230 named fields (camelCase view of the server shape).
    emailEnabled: settings?.email_enabled, emailAddress: settings?.email_address,
    emailVerified: settings?.email_verified, smsEnabled: settings?.sms_enabled,
    phoneNumber: settings?.phone_number, phoneVerified: settings?.phone_verified,
    dashboardEnabled: settings?.dashboard_enabled, primaryMethod: settings?.primary_method,
    backupMethod: settings?.backup_method, deliveryTiming: settings?.delivery_timing,
    receiveConfirmation: settings?.receive_confirmation,
    receiveReminders: settings?.receive_reminders,
    languagePreference: settings?.language_preference,
  };
}
