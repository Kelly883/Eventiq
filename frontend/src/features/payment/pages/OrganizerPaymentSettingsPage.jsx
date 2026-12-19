import React, { useCallback, useEffect, useState } from 'react';
import PaymentPageHeader from '../components/PaymentPageHeader';
import { useOrganizerPayoutSettings } from '../hooks/useOrganizerPayoutSettings';
import { showToast } from '../../../lib/api';

const GATEWAY_DEFS = {
  paystack: {
    name: 'Paystack',
    badge: 'bg-sky-50 text-sky-700 ring-sky-200',
    statusKey: 'paystackConnectStatus',
    businessNameKey: 'paystackBusinessName',
    subaccountCodeKey: 'paystackSubaccountCode',
    recipientCodeKey: 'paystackRecipientCode',
    connectedAtKey: 'paystackConnectedAt',
  },
  flutterwave: {
    name: 'Flutterwave',
    badge: 'bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-200',
    statusKey: 'flutterwaveConnectStatus',
    businessNameKey: 'flutterwaveBusinessName',
    subaccountCodeKey: 'flutterwaveSubaccountId',
    recipientCodeKey: 'flutterwaveBusinessReference',
    connectedAtKey: 'flutterwaveConnectedAt',
  },
};

const STATUS_META = {
  enabled: {
    label: 'Connected & active',
    tone: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    helper: 'Your subaccount is active. Payments are split to your payouts whenever supported.',
  },
  pending: {
    label: 'Pending verification',
    tone: 'bg-amber-50 text-amber-700 ring-amber-200',
    helper: 'Setup is in progress with the gateway. Check back after verification completes.',
  },
  disabled: {
    label: 'Disabled',
    tone: 'bg-rose-50 text-rose-700 ring-rose-200',
    helper: 'Payments to this subaccount are paused. Contact Eventiq support to re-enable.',
  },
  not_connected: {
    label: 'Not connected',
    tone: 'bg-slate-100 text-slate-600 ring-slate-200',
    helper:
      'No gateway subaccount is configured yet, so ticket payments are not split to you automatically. ' +
      'Subaccounts are set up by Eventiq during organizer onboarding — there is no self-serve connect flow yet. ' +
      'Email support@eventiq.com to request onboarding. You can still add the bank account payouts are sent to below.',
  },
};

const statusMeta = (status) => STATUS_META[status] ?? STATUS_META.not_connected;

// The API only ever returns account_number_last4.
const maskLast4 = (last4) => (last4 ? `••••••${last4}` : '—');

const errorMessage = (err, fallback) => {
  if (err?.response?.status === 403) {
    return 'Your organizer access could not be verified. If this persists, contact support.';
  }
  const errors = err?.response?.data?.errors;
  if (errors && typeof errors === 'object') {
    const first = Object.values(errors).flat().filter(Boolean)[0];
    if (first) return first;
  }
  return err?.response?.data?.message || err?.message || fallback;
};

const EMPTY_FORM = {
  bank_name: '',
  bank_code: '',
  account_number: '',
  account_name: '',
  gateway: 'paystack',
  is_default: true,
  current_password: '',
};

const inputClass =
  'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:opacity-50';

export default function OrganizerPaymentSettingsPage() {
  // Gateway status and payout bank accounts load independently: one
  // failing must not hide the other section.
  const [settings, setSettings] = useState(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState(null);
  const [payoutMethods, setPayoutMethods] = useState([]);
  const [methodsLoading, setMethodsLoading] = useState(true);
  const [methodsError, setMethodsError] = useState(null);

  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState(null);
  const [formSuccess, setFormSuccess] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyMethodId, setBusyMethodId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  const {
    fetchSettings,
    fetchPayoutMethods,
    addPayoutMethod,
    verifyPayoutMethod,
    deletePayoutMethod,
  } = useOrganizerPayoutSettings();

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    setSettingsError(null);
    try {
      setSettings(await fetchSettings());
    } catch (err) {
      setSettingsError(errorMessage(err, 'Something went wrong loading your gateway status.'));
    } finally {
      setSettingsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMethods = useCallback(async () => {
    setMethodsLoading(true);
    setMethodsError(null);
    try {
      setPayoutMethods(await fetchPayoutMethods());
    } catch (err) {
      setMethodsError(errorMessage(err, 'Something went wrong loading your payout bank account.'));
    } finally {
      setMethodsLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    loadSettings();
    loadMethods();
  }, [loadSettings, loadMethods]);

  // Changing an existing payout destination requires password
  // re-authentication and starts a 48-hour cooling-off period.
  const isChange = payoutMethods.length > 0;

  const updateForm = (key, value) => {
    setFormError(null);
    setFormSuccess(null);
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleAdd = async (event) => {
    event.preventDefault();
    setFormError(null);
    setFormSuccess(null);
    if (!/^\d{10}$/.test(form.account_number.trim())) {
      setFormError('Account number must be exactly 10 digits.');
      return;
    }
    if (!form.bank_code.trim()) {
      setFormError('Bank code is required so the account can be verified with the gateway.');
      return;
    }
    if (isChange && !form.current_password) {
      setFormError('Enter your current password to change your payout bank account.');
      return;
    }
    setSubmitting(true);
    try {
      const created = await addPayoutMethod({
        bank_code: form.bank_code.trim(),
        bank_name: form.bank_name.trim() || null,
        account_number: form.account_number.trim(),
        account_name: form.account_name.trim() || null,
        is_default: form.is_default,
        gateway: form.gateway,
        ...(isChange ? { current_password: form.current_password } : {}),
      });
      setForm(EMPTY_FORM);
      await loadMethods();
      const cooling = created?.cooling_off_until || created?.payout_available_at;
      setFormSuccess(
        cooling && new Date(cooling) > new Date()
          ? `Bank account added. For your security, payouts to it are paused until ${new Date(cooling).toLocaleString()} (48-hour cooling-off after a change).`
          : 'Bank account added.',
      );
      showToast('Payout bank account added', '', 'success');
    } catch (err) {
      setFormError(errorMessage(err, 'Could not add this bank account.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify = async (method) => {
    setBusyMethodId(method.id);
    setFormError(null);
    setFormSuccess(null);
    try {
      await verifyPayoutMethod(method.id, form.gateway);
      await loadMethods();
      setFormSuccess('Bank account verified with the gateway.');
      showToast('Bank account verified', '', 'success');
    } catch (err) {
      setFormError(errorMessage(err, 'Bank account could not be verified.'));
    } finally {
      setBusyMethodId(null);
    }
  };

  const handleDelete = async (method) => {
    setBusyMethodId(method.id);
    setFormError(null);
    setFormSuccess(null);
    try {
      await deletePayoutMethod(method.id);
      setConfirmDeleteId(null);
      await loadMethods();
      setFormSuccess('Bank account removed.');
      showToast('Payout bank account removed', '', 'success');
    } catch (err) {
      setFormError(errorMessage(err, 'Could not remove this bank account.'));
    } finally {
      setBusyMethodId(null);
    }
  };

  const sectionError = (message, retry) => (
    <div className="rounded-xl border border-rose-200 bg-rose-50 p-5" role="alert">
      <p className="text-sm font-medium text-rose-900">{message}</p>
      <button
        type="button"
        onClick={retry}
        className="mt-3 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 transition-colors"
      >
        Try again
      </button>
    </div>
  );

  return (
    <div>
      <PaymentPageHeader
        title="Payment Settings"
        subtitle="Your Paystack and Flutterwave gateway configuration and payout bank account."
        crumbs={[
          { label: 'Organizer Settings', to: '/organizer/settings' },
          { label: 'Payment Settings' },
        ]}
        backTo="/organizer/settings"
        backLabel="Back to Organizer Settings"
      />

      <div className="space-y-6">
        <section aria-label="Gateway status">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Payment gateways</h3>
          {settingsLoading ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500" role="status">
              Loading your gateway status…
            </div>
          ) : settingsError ? (
            sectionError(settingsError, loadSettings)
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {Object.entries(GATEWAY_DEFS).map(([gateway, def]) => {
                const rawStatus = settings?.[def.statusKey] ?? null;
                const normalizedStatus = rawStatus === 'enabled' ? 'enabled' : rawStatus || 'not_connected';
                const meta = statusMeta(normalizedStatus);
                const businessName = settings?.[def.businessNameKey];
                const subaccountCode = settings?.[def.subaccountCodeKey];
                const recipientCode = settings?.[def.recipientCodeKey];
                const connectedAt = settings?.[def.connectedAtKey];

                return (
                  <div key={gateway} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${def.badge}`}
                      >
                        {def.name}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${meta.tone}`}
                      >
                        {meta.label}
                      </span>
                    </div>

                    <dl className="mt-4 space-y-2 text-sm">
                      <div className="flex items-center justify-between gap-3">
                        <dt className="text-slate-500">Business name</dt>
                        <dd className="font-semibold text-slate-900">{businessName || '—'}</dd>
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <dt className="text-slate-500">Subaccount</dt>
                        <dd className="font-mono text-xs text-slate-700">{subaccountCode || '—'}</dd>
                      </div>
                      {recipientCode && def.recipientCodeKey === 'paystackRecipientCode' && (
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Recipient</dt>
                          <dd className="font-mono text-xs text-slate-700">{recipientCode}</dd>
                        </div>
                      )}
                      {recipientCode && def.recipientCodeKey === 'flutterwaveBusinessReference' && (
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Reference</dt>
                          <dd className="font-mono text-xs text-slate-700">{recipientCode}</dd>
                        </div>
                      )}
                      {connectedAt && (
                        <div className="flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Connected at</dt>
                          <dd className="text-slate-700">{new Date(connectedAt).toLocaleDateString()}</dd>
                        </div>
                      )}
                    </dl>

                    <p className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">{meta.helper}</p>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section aria-label="Payout methods">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Payout bank account</h3>
            <span className="text-xs text-slate-400">Where payouts are sent</span>
          </div>

          {methodsLoading ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500" role="status">
              Loading your payout bank account…
            </div>
          ) : methodsError ? (
            sectionError(methodsError, loadMethods)
          ) : (
            <>
              {payoutMethods.length > 0 ? (
                <ul className="space-y-3" aria-label="Payout methods">
                  {payoutMethods.map((method) => {
                    const coolingUntil = method.cooling_off_until || null;
                    const cooling = coolingUntil && new Date(coolingUntil) > new Date();
                    const verified = method.verification_status === 'verified';
                    return (
                      <li key={method.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <span className="text-lg">🏦</span>
                            <div>
                              <div className="text-sm font-semibold text-slate-900">
                                {method.account_name || 'Bank account'}
                              </div>
                              <div className="text-xs text-slate-500">
                                {method.bank_name || 'Bank'} · {maskLast4(method.account_number_last4)}
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${
                                verified
                                  ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                                  : 'bg-amber-50 text-amber-700 ring-amber-200'
                              }`}
                            >
                              {verified ? 'Verified' : 'Not verified'}
                            </span>
                            {method.is_default ? (
                              <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                                Default payout method
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400">Standby</span>
                            )}
                          </div>
                        </div>

                        {cooling && (
                          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800" role="status">
                            Cooling-off: payouts to this account are paused until{' '}
                            {new Date(coolingUntil).toLocaleString()} (48 hours after a bank-account change).
                          </p>
                        )}

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {!verified && (
                            <button
                              type="button"
                              onClick={() => handleVerify(method)}
                              disabled={busyMethodId === method.id}
                              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                            >
                              {busyMethodId === method.id ? 'Verifying…' : 'Verify account'}
                            </button>
                          )}
                          {confirmDeleteId === method.id ? (
                            <>
                              <span className="text-xs text-slate-600">
                                Remove this account? Payouts will have nowhere to go until you add another.
                              </span>
                              <button
                                type="button"
                                onClick={() => handleDelete(method)}
                                disabled={busyMethodId === method.id}
                                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 transition-colors"
                              >
                                {busyMethodId === method.id ? 'Removing…' : 'Confirm remove'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(method.id)}
                              className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 transition-colors"
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
                  No payout bank account configured yet. Payouts require a verified bank account — add one below.
                </div>
              )}

              <form
                onSubmit={handleAdd}
                className="mt-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"
                aria-label={isChange ? 'Change payout bank account' : 'Add payout bank account'}
              >
                <h4 className="text-sm font-semibold text-slate-900">
                  {isChange ? 'Add a different bank account' : 'Add payout bank account'}
                </h4>
                <p className="mt-1 text-xs text-slate-500">
                  We verify the account holder name with Paystack or Flutterwave when you add the
                  account. Only the last 4 digits are ever shown back to you.
                  {isChange &&
                    ' Because you already have a payout account, changing it requires your password and payouts to the new account pause for 48 hours.'}
                </p>

                {formError && (
                  <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800" role="alert">
                    {formError}
                  </p>
                )}
                {formSuccess && (
                  <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800" role="status">
                    {formSuccess}
                  </p>
                )}

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="payout-bank-name" className="text-xs font-semibold text-slate-700">
                      Bank name
                    </label>
                    <input
                      id="payout-bank-name"
                      className={inputClass}
                      value={form.bank_name}
                      onChange={(e) => updateForm('bank_name', e.target.value)}
                      placeholder="e.g. GTBank"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label htmlFor="payout-bank-code" className="text-xs font-semibold text-slate-700">
                      Bank code
                    </label>
                    <input
                      id="payout-bank-code"
                      className={inputClass}
                      value={form.bank_code}
                      onChange={(e) => updateForm('bank_code', e.target.value)}
                      placeholder="Gateway bank code, e.g. 058"
                      autoComplete="off"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="payout-account-number" className="text-xs font-semibold text-slate-700">
                      Account number (10 digits)
                    </label>
                    <input
                      id="payout-account-number"
                      className={inputClass}
                      value={form.account_number}
                      onChange={(e) => updateForm('account_number', e.target.value.replace(/\D/g, '').slice(0, 10))}
                      inputMode="numeric"
                      autoComplete="off"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="payout-account-name" className="text-xs font-semibold text-slate-700">
                      Account name (optional)
                    </label>
                    <input
                      id="payout-account-name"
                      className={inputClass}
                      value={form.account_name}
                      onChange={(e) => updateForm('account_name', e.target.value)}
                      placeholder="Replaced by the gateway-verified name when available"
                      autoComplete="off"
                    />
                  </div>
                  <div>
                    <label htmlFor="payout-gateway" className="text-xs font-semibold text-slate-700">
                      Verify with
                    </label>
                    <select
                      id="payout-gateway"
                      className={inputClass}
                      value={form.gateway}
                      onChange={(e) => updateForm('gateway', e.target.value)}
                    >
                      <option value="paystack">Paystack</option>
                      <option value="flutterwave">Flutterwave</option>
                    </select>
                  </div>
                  {isChange && (
                    <div>
                      <label htmlFor="payout-current-password" className="text-xs font-semibold text-slate-700">
                        Current password (required to change payout account)
                      </label>
                      <input
                        id="payout-current-password"
                        type="password"
                        className={inputClass}
                        value={form.current_password}
                        onChange={(e) => updateForm('current_password', e.target.value)}
                        autoComplete="current-password"
                        required
                      />
                    </div>
                  )}
                </div>

                <label className="mt-4 flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={form.is_default}
                    onChange={(e) => updateForm('is_default', e.target.checked)}
                  />
                  Make this the default payout account
                </label>

                <button
                  type="submit"
                  disabled={submitting}
                  className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                >
                  {submitting ? 'Adding…' : 'Add bank account'}
                </button>
              </form>
            </>
          )}
        </section>

        <p className="text-xs text-slate-400">
          Eventiq pays out through Paystack and Flutterwave — there is no Stripe Connect account to
          link. Gateway subaccounts are configured through Eventiq onboarding (support@eventiq.com);
          your payout bank account above is managed by you. No secrets are ever shown.
        </p>
      </div>
    </div>
  );
}
