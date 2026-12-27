import React, { useEffect, useState } from 'react';
import PaymentPageHeader from '../components/PaymentPageHeader';
import GatewayConnectStatusDisplay from '../components/GatewayConnectStatusDisplay';
import { useOrganizerPayoutStore, organizerErrorMessage } from '../store/paymentStores';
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

// The API only ever returns account_number_last4.
const maskLast4 = (last4) => (last4 ? `••••••${last4}` : '—');

const errorMessage = organizerErrorMessage;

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
  // PRD 243: gateway connect status + payout methods live in the
  // organizer payout store (Paystack/Flutterwave — no Stripe Connect
  // redirect exists). The bank form below stays local: it holds an
  // account number + current password and must not enter a global
  // store. Sections load independently: one failing must not hide
  // the other.
  const settings = useOrganizerPayoutStore((state) => state.settings);
  const settingsLoading = useOrganizerPayoutStore((state) => state.settingsLoading);
  const settingsError = useOrganizerPayoutStore((state) => state.settingsError);
  const settingsErrorStatus = useOrganizerPayoutStore((state) => state.settingsErrorStatus);
  const payoutMethods = useOrganizerPayoutStore((state) => state.payoutMethods);
  const hasHadPayoutMethod = useOrganizerPayoutStore((state) => state.hasHadPayoutMethod);
  const payoutVerification = useOrganizerPayoutStore((state) => state.payoutVerification);
  const methodsLoading = useOrganizerPayoutStore((state) => state.methodsLoading);
  const methodsError = useOrganizerPayoutStore((state) => state.methodsError);
  const methodsErrorStatus = useOrganizerPayoutStore((state) => state.methodsErrorStatus);
  const busyMethodId = useOrganizerPayoutStore((state) => state.busyMethodId);
  const fetchSettings = useOrganizerPayoutStore((state) => state.fetchSettings);
  const fetchPayoutMethods = useOrganizerPayoutStore((state) => state.fetchPayoutMethods);
  const addPayoutMethod = useOrganizerPayoutStore((state) => state.addPayoutMethod);
  const verifyPayoutMethod = useOrganizerPayoutStore((state) => state.verifyPayoutMethod);
  const deletePayoutMethod = useOrganizerPayoutStore((state) => state.deletePayoutMethod);

  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState(null);
  const [formSuccess, setFormSuccess] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletePassword, setDeletePassword] = useState('');

  const loadSettings = () => fetchSettings().catch(() => undefined);
  const loadMethods = () => fetchPayoutMethods().catch(() => undefined);

  useEffect(() => {
    loadSettings();
    loadMethods();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Changing an existing payout destination requires password
  // re-authentication and starts a 48-hour cooling-off period.
  // Deleting every account does not reset this: if the organizer
  // has ever had a payout method, the next add is still a change.
  const isChange = payoutMethods.length > 0 || hasHadPayoutMethod;
  const payoutBlocked = payoutVerification && payoutVerification.payoutEligible === false;
  const fraudHold = payoutVerification?.reasons?.includes('fraud_hold');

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
      const cooling = created?.cooling_off_until || created?.payout_available_at;
      const unverifiedNote = created?.verification_status && created.verification_status !== 'verified'
        ? ' It is labelled Not verified: payouts cannot be sent to it until the account is verified.'
        : '';
      setFormSuccess(
        (cooling && new Date(cooling) > new Date()
          ? `Bank account added. For your security, payouts to it are paused until ${new Date(cooling).toLocaleString()} (48-hour cooling-off after a change).`
          : 'Bank account added.') + unverifiedNote,
      );
      showToast('Payout bank account added', '', 'success');
    } catch (err) {
      setFormError(errorMessage(err, 'Could not add this bank account.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify = async (method) => {
    setFormError(null);
    setFormSuccess(null);
    try {
      await verifyPayoutMethod(method.id, form.gateway);
      setFormSuccess('Bank account verified with the gateway.');
      showToast('Bank account verified', '', 'success');
    } catch (err) {
      setFormError(errorMessage(err, 'Bank account could not be verified.'));
    }
  };

  const handleDelete = async (method) => {
    setFormError(null);
    setFormSuccess(null);
    if (!deletePassword) {
      setFormError('Enter your current password to remove your payout bank account.');
      return;
    }
    try {
      await deletePayoutMethod(method.id, deletePassword);
      setConfirmDeleteId(null);
      setDeletePassword('');
      setFormSuccess('Bank account removed.');
      showToast('Payout bank account removed', '', 'success');
    } catch (err) {
      setFormError(errorMessage(err, 'Could not remove this bank account.'));
    }
  };

  const sectionError = (message, retry, status = null) => (
    <div className="rounded-xl border border-rose-200 bg-rose-50 p-5" role="alert">
      <p className="text-sm font-medium text-rose-900">
        {status === 403
          ? 'Access Denied - Only organizers can configure payments.'
          : message}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={retry}
          className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 transition-colors"
        >
          Retry
        </button>
        {status === 403 && (
          <a href="/organizer/settings" className="text-xs font-semibold text-rose-900 underline">
            Go back
          </a>
        )}
      </div>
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
            sectionError(settingsError, loadSettings, settingsErrorStatus)
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {Object.entries(GATEWAY_DEFS).map(([gateway, def]) => {
                const rawStatus = settings?.[def.statusKey] ?? null;
                const normalizedStatus = rawStatus === 'enabled' ? 'enabled' : rawStatus || 'not_connected';
                const businessName = settings?.[def.businessNameKey];
                const subaccountCode = settings?.[def.subaccountCodeKey];
                const recipientCode = settings?.[def.recipientCodeKey];
                const connectedAt = settings?.[def.connectedAtKey];

                return (
                  <GatewayConnectStatusDisplay
                    key={gateway}
                    gatewayName={def.name}
                    badgeClass={def.badge}
                    status={normalizedStatus}
                    businessName={businessName}
                    subaccountCode={subaccountCode}
                    recipientCode={recipientCode}
                    recipientLabel={def.recipientCodeKey === 'flutterwaveBusinessReference' ? 'Reference' : 'Recipient'}
                    connectedAt={connectedAt}
                  />
                );
              })}
            </div>
          )}
        </section>

        {payoutBlocked && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-5" role="alert">
            <p className="text-sm font-semibold text-amber-900">
              {fraudHold ? 'Payouts are paused' : 'Complete verification to receive payouts'}
            </p>
            <p className="mt-1 text-sm text-amber-800">
              {fraudHold
                ? 'Your account is under review, so settlements and payouts are paused. Contact support for help.'
                : 'Payouts are blocked until you verify your phone number and bank account. This applies to every organizer, including existing accounts.'}
            </p>
            {!fraudHold && (
              <a
                href="/organizer/verification"
                className="mt-3 inline-block rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 transition-colors"
              >
                Go to verification
              </a>
            )}
          </div>
        )}

        <section aria-label="Payout methods">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">Payout bank account</h3>
            <span className="text-xs text-slate-400">Where payouts are sent</span>
          </div>

          {methodsLoading ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500" role="status">
              Loading your payout bank account…
            </div>
          ) : methodsError ? (
            sectionError(methodsError, loadMethods, methodsErrorStatus)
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
                          <div className="flex min-w-0 items-center gap-3">
                            <span className="text-lg">🏦</span>
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-900 break-words">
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
                              disabled={busyMethodId !== null}
                              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors"
                            >
                              {busyMethodId === method.id ? 'Verifying…' : 'Verify account'}
                            </button>
                          )}
                          {confirmDeleteId === method.id ? (
                            <>
                              <span className="text-xs text-slate-600">
                                Remove this account? Payouts will have nowhere to go until you add another.
                                {verified &&
                                  ' Removing your last verified account also removes your bank verification, so payouts stay blocked until you verify a bank account again.'}
                              </span>
                              <label className="text-xs font-semibold text-slate-700" htmlFor={`delete-password-${method.id}`}>
                                Current password (required to remove)
                              </label>
                              <input
                                id={`delete-password-${method.id}`}
                                type="password"
                                className={`${inputClass} max-w-xs`}
                                value={deletePassword}
                                onChange={(e) => setDeletePassword(e.target.value)}
                                autoComplete="current-password"
                              />
                              <button
                                type="button"
                                onClick={() => handleDelete(method)}
                                disabled={busyMethodId !== null}
                                className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 transition-colors"
                              >
                                {busyMethodId === method.id ? 'Removing…' : 'Confirm remove'}
                              </button>
                              <button
                                type="button"
                                disabled={busyMethodId !== null}
                                onClick={() => { setConfirmDeleteId(null); setDeletePassword(''); }}
                                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={busyMethodId !== null}
                              onClick={() => setConfirmDeleteId(method.id)}
                              className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 transition-colors"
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
                  {hasHadPayoutMethod &&
                    ' Because you had a payout account before, adding one now requires your password and payouts to it pause for 48 hours.'}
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
                  account. Only the last 4 digits are ever shown back to you. Payouts are only sent
                  once you are verified (phone + bank); an account the gateway cannot verify is
                  labelled Not verified and cannot receive payouts, and if you are already verified
                  it will not be saved at all.
                  {isChange &&
                    ' Because you have had a payout account before, adding one requires your password and payouts to the new account pause for 48 hours.'}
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
