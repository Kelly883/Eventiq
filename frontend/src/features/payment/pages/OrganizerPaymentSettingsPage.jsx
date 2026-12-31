import React, { useEffect, useRef, useState } from 'react';
import PaymentPageHeader from '../components/PaymentPageHeader';
import GatewayConnectStatusDisplay from '../components/GatewayConnectStatusDisplay';
import { useOrganizerPayoutStore, organizerErrorMessage } from '../store/paymentStores';
import { api, showToast } from '../../../lib/api';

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
  'mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 shadow-sm transition focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 disabled:opacity-50';


// Major Nigerian banks with their gateway (CBN) codes. Choosing one
// fills Bank name + Bank code; both stay editable for banks not listed
// or gateway-specific codes. OPay/PalmPay codes below are the
// Flutterwave variants (999992/999991); Paystack uses 100004/100033
// for the same institutions and the backend translates per gateway
// (BankCodes), so either stored variant verifies on both.
const NIGERIAN_BANKS = [
  ['Access Bank', '044'], ['Citibank Nigeria', '023'], ['Ecobank Nigeria', '050'],
  ['Fidelity Bank', '070'], ['First Bank of Nigeria', '011'],
  ['First City Monument Bank (FCMB)', '214'], ['Guaranty Trust Bank (GTBank)', '058'],
  ['Heritage Bank', '030'], ['Jaiz Bank', '301'], ['Keystone Bank', '082'],
  ['Kuda Bank', '50211'], ['Moniepoint MFB', '50515'], ['OPay', '999992'],
  ['PalmPay', '999991'], ['Polaris Bank', '076'], ['Providus Bank', '101'],
  ['Stanbic IBTC Bank', '221'], ['Standard Chartered Bank', '068'],
  ['Sterling Bank', '232'], ['SunTrust Bank', '100'], ['Titan Trust Bank', '102'],
  ['Union Bank', '032'], ['United Bank for Africa (UBA)', '033'],
  ['Unity Bank', '215'], ['Wema Bank', '035'], ['Zenith Bank', '057'],
];

const bankInitials = (name) =>
  (name || 'Bank').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

const SkeletonCard = ({ label }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" role="status" aria-busy="true" aria-label={label}>
    <div className="h-4 w-32 animate-pulse rounded bg-slate-200" />
    <div className="mt-4 space-y-2.5">
      <div className="h-3.5 w-full animate-pulse rounded bg-slate-100" />
      <div className="h-3.5 w-4/5 animate-pulse rounded bg-slate-100" />
      <div className="h-3.5 w-3/5 animate-pulse rounded bg-slate-100" />
    </div>
    <span className="sr-only">{label}</span>
  </div>
);

const SectionHeading = ({ step, title, hint }) => (
  <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
    <h3 className="flex items-center gap-2.5 text-base font-bold text-slate-900">
      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">{step}</span>
      {title}
    </h3>
    {hint && <span className="text-xs text-slate-400">{hint}</span>}
  </div>
);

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
  // Account-name auto-resolve: idle | pending (debouncing) |
  // resolving | verified | error | needs-password | manual.
  const [resolveState, setResolveState] = useState({ status: 'idle', message: null });
  const resolveSeq = useRef(0);
  const attemptedResolve = useRef(null);
  // Per-method gateway choice, only for legacy accounts saved
  // before the gateway was stored on the method. Never borrowed
  // from the add-form selector below.
  const [verifyGatewayByMethod, setVerifyGatewayByMethod] = useState({});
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

  // Auto-resolve the account holder name once a bank is chosen and
  // the account number reaches 10 digits, via the selected gateway.
  // Debounced so typing does not fire a gateway lookup per keystroke;
  // a sequence guard drops stale responses if the inputs change
  // mid-flight, and the same tuple is never re-asked. The backend
  // requires the current password before it will probe a name
  // (first account included), so we wait for it (the password is
  // part of the attempt key, so correcting it retries).
  const resolveTuple = `${form.gateway}|${form.bank_code.trim()}|${form.account_number}`;
  const canResolve = /^\d{10}$/.test(form.account_number) && form.bank_code.trim() !== '';

  const runResolve = async (attemptKey, payload) => {
    const seq = ++resolveSeq.current;
    attemptedResolve.current = attemptKey;
    setResolveState({ status: 'resolving', message: null });
    try {
      const { data } = await api.post('/organizer/payout-methods/resolve-account', payload);
      if (resolveSeq.current !== seq) return;
      const name = (data?.account_name || '').trim();
      if (!name) throw new Error('empty account name');
      // Backend returns a masked name (initials) so this endpoint
      // cannot be used to harvest holder names; it is a
      // confirmation cue only and must not be submitted as the
      // account name (the add re-resolves the full name server-side).
      if (!data?.account_name_masked) {
        setForm((prev) => ({ ...prev, account_name: name }));
      }
      setResolveState({ status: 'verified', message: name });
    } catch (err) {
      if (resolveSeq.current !== seq) return;
      const message = err?.response?.status === 503 && err.response.data?.message
        ? err.response.data.message
        : organizerErrorMessage(err, 'We could not check this account name. Check the details and try again.');
      setResolveState({ status: 'error', message });
    }
  };

  useEffect(() => {
    if (!canResolve) {
      attemptedResolve.current = null;
      setResolveState((prev) => (prev.status === 'idle' ? prev : { status: 'idle', message: null }));
      return undefined;
    }
    if (!form.current_password) {
      setResolveState((prev) => (prev.status === 'needs-password' ? prev : { status: 'needs-password', message: null }));
      return undefined;
    }
    const attemptKey = `${resolveTuple}|${form.current_password}`;
    if (attemptedResolve.current === attemptKey) return undefined;
    setResolveState({ status: 'pending', message: null });
    const payload = {
      gateway: form.gateway,
      bank_code: form.bank_code.trim(),
      account_number: form.account_number,
      current_password: form.current_password,
    };
    const timer = setTimeout(() => runResolve(attemptKey, payload), 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolveTuple, canResolve, isChange, form.current_password]);

  const retryResolve = () => {
    attemptedResolve.current = null;
    const attemptKey = `${resolveTuple}|${form.current_password}`;
    runResolve(attemptKey, {
      gateway: form.gateway,
      bank_code: form.bank_code.trim(),
      account_number: form.account_number,
      current_password: form.current_password,
    });
  };

  const payoutBlocked = payoutVerification && payoutVerification.payoutEligible === false;
  const fraudHold = payoutVerification?.reasons?.includes('fraud_hold');

  const updateForm = (key, value) => {
    setFormError(null);
    setFormSuccess(null);
    // Hand-editing the resolved name means it is no longer the
    // gateway-verified name as typed (the backend re-resolves on
    // add either way).
    if (key === 'account_name') {
      setResolveState((prev) => (prev.status === 'verified' ? { status: 'manual', message: null } : prev));
    }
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
    // Adding re-resolves server-side; cancel any in-flight lookup so
    // it cannot refill the form after a successful add.
    resolveSeq.current += 1;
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
      attemptedResolve.current = null;
      setResolveState({ status: 'idle', message: null });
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
    // The account's own gateway: stored on the method when it was
    // added, or the explicit per-method choice for legacy accounts.
    // Deliberately NOT form.gateway — that selector belongs to the
    // add-account form and probing the wrong gateway fails good
    // accounts.
    const gateway = method.gateway || verifyGatewayByMethod[method.id];
    if (!gateway) {
      setFormError('Choose which gateway should verify this account (Paystack or Flutterwave).');
      return;
    }
    try {
      await verifyPayoutMethod(method.id, gateway);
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

  const defaultMethod = payoutMethods.find((m) => m.is_default) || payoutMethods[0] || null;
  const defaultVerified = defaultMethod?.verification_status === 'verified';
  const defaultCooling = defaultMethod?.cooling_off_until
    && new Date(defaultMethod.cooling_off_until) > new Date();
  const gatewaysConnected = settings
    ? Object.values(GATEWAY_DEFS).filter((d) => settings[d.statusKey] === 'enabled').length
    : null;
  const readiness = fraudHold
    ? { label: 'Payouts paused', detail: 'Your account is under review. Contact support for help.', tone: 'bg-rose-400/20 text-rose-100 ring-rose-300/40' }
    : payoutBlocked
      ? { label: 'Action needed', detail: 'Verify your phone number and bank account to receive payouts.', tone: 'bg-amber-400/20 text-amber-100 ring-amber-300/40' }
      : !defaultMethod
        ? { label: 'No payout account yet', detail: 'Add a verified bank account below so payouts have somewhere to go.', tone: 'bg-amber-400/20 text-amber-100 ring-amber-300/40' }
        : !defaultVerified
          ? { label: 'Bank not verified', detail: 'Verify your default bank account — payouts cannot be sent to it yet.', tone: 'bg-amber-400/20 text-amber-100 ring-amber-300/40' }
          : defaultCooling
            ? { label: 'Cooling-off in progress', detail: `Payouts to your new account resume ${new Date(defaultMethod.cooling_off_until).toLocaleString()}.`, tone: 'bg-sky-400/20 text-sky-100 ring-sky-300/40' }
            : { label: 'Ready to receive payouts', detail: 'Your default bank account is verified. Net ticket money is paid there after each settlement.', tone: 'bg-emerald-400/20 text-emerald-100 ring-emerald-300/40' };
  const accountDigits = form.account_number.length;
  const accountValid = accountDigits === 10;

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

      {/* Payout readiness summary — derived only from real account state */}
      <section
        aria-label="Payout readiness"
        className="overflow-hidden rounded-2xl bg-gradient-to-br from-indigo-700 via-indigo-600 to-violet-600 p-5 text-white shadow-md sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-widest text-indigo-200">Payout readiness</p>
            {methodsLoading ? (
              <p className="mt-2 text-lg font-bold" role="status">Checking your payout setup…</p>
            ) : (
              <>
                <p className="mt-1.5 flex flex-wrap items-center gap-2.5 text-xl font-extrabold sm:text-2xl">
                  {readiness.label}
                  <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${readiness.tone}`}>
                    {defaultVerified && !payoutBlocked ? 'Ready' : 'Not ready'}
                  </span>
                </p>
                <p className="mt-1 max-w-xl text-sm text-indigo-100">{readiness.detail}</p>
              </>
            )}
          </div>
          <a
            href="/organizer/payouts"
            className="shrink-0 rounded-full bg-white px-4 py-2 text-sm font-bold text-indigo-700 shadow-sm transition hover:bg-indigo-50"
          >
            View payouts →
          </a>
        </div>
        <dl className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl bg-white/10 px-4 py-3 ring-1 ring-inset ring-white/15">
            <dt className="text-xs font-medium text-indigo-200">Default payout account</dt>
            <dd className="mt-0.5 truncate text-sm font-bold">
              {methodsLoading ? 'Loading…' : defaultMethod
                ? `${defaultMethod.bank_name || 'Bank'} — ends ${defaultMethod.account_number_last4 || '••••'}`
                : 'None added yet'}
            </dd>
          </div>
          <div className="rounded-xl bg-white/10 px-4 py-3 ring-1 ring-inset ring-white/15">
            <dt className="text-xs font-medium text-indigo-200">Gateways connected</dt>
            <dd className="mt-0.5 text-sm font-bold">
              {settingsLoading || gatewaysConnected === null ? 'Loading…' : `${gatewaysConnected} of 2 (Paystack, Flutterwave)`}
            </dd>
          </div>
          <div className="rounded-xl bg-white/10 px-4 py-3 ring-1 ring-inset ring-white/15">
            <dt className="text-xs font-medium text-indigo-200">How you get paid</dt>
            <dd className="mt-0.5 text-sm font-bold">Net of commission, per settlement</dd>
          </div>
        </dl>
        <ol className="mt-5 grid gap-3 text-sm sm:grid-cols-3" aria-label="How payouts reach you">
          {[
            ['1', 'Attendees pay', 'Ticket money is collected by Paystack or Flutterwave and held in the platform gateway balance.'],
            ['2', 'Commission is deducted', 'The platform commission is calculated on each ticket; refunds and fees come off too.'],
            ['3', 'You receive the net', 'After a settlement is approved, the net amount is transferred to your default bank account.'],
          ].map(([n, title, body]) => (
            <li key={n} className="flex gap-3 rounded-xl bg-indigo-950/25 px-4 py-3 ring-1 ring-inset ring-white/10">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-xs font-extrabold text-indigo-700">{n}</span>
              <span>
                <span className="block font-bold">{title}</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-indigo-100">{body}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <div className="mt-8 space-y-10">
        <section aria-label="Gateway status">
          <SectionHeading step="1" title="Payment gateways" hint="Where ticket money is collected" />
          {settingsLoading ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <SkeletonCard label="Loading your gateway status…" />
              <SkeletonCard label="Loading your gateway status…" />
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
          <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-amber-200 bg-amber-50 p-5" role="alert">
            <div className="min-w-0 max-w-xl">
              <p className="text-sm font-bold text-amber-900">
                {fraudHold ? 'Payouts are paused' : 'Complete verification to receive payouts'}
              </p>
              <p className="mt-1 text-sm text-amber-800">
                {fraudHold
                  ? 'Your account is under review, so settlements and payouts are paused. Contact support for help.'
                  : 'Payouts are blocked until you verify your phone number and bank account. This applies to every organizer, including existing accounts.'}
              </p>
            </div>
            {!fraudHold && (
              <a
                href="/organizer/verification"
                className="shrink-0 rounded-full bg-amber-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-amber-700"
              >
                Go to verification
              </a>
            )}
          </div>
        )}

        <section aria-label="Payout methods">
          <SectionHeading step="2" title="Payout bank account" hint="Where payouts are sent" />

          {methodsLoading ? (
            <div className="space-y-3">
              <SkeletonCard label="Loading your payout bank account…" />
              <SkeletonCard label="Loading your payout bank account…" />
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
                      <li
                        key={method.id}
                        className={`rounded-2xl border bg-white p-4 shadow-sm sm:p-5 ${
                          method.is_default ? 'border-indigo-300 ring-1 ring-indigo-100' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-3.5">
                            <span
                              aria-hidden="true"
                              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-sm font-extrabold text-white shadow-sm"
                            >
                              {bankInitials(method.bank_name)}
                            </span>
                            <div className="min-w-0">
                              <div className="break-words text-base font-bold text-slate-900">
                                {method.account_name || 'Bank account'}
                              </div>
                              <div className="text-sm text-slate-500">
                                {method.bank_name || 'Bank'} · {maskLast4(method.account_number_last4)}
                                {method.gateway && GATEWAY_DEFS[method.gateway]
                                  ? ` · via ${GATEWAY_DEFS[method.gateway].name}`
                                  : ''}
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-inset ${
                                verified
                                  ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                                  : 'bg-amber-50 text-amber-700 ring-amber-200'
                              }`}
                            >
                              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${verified ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                              {verified ? 'Verified' : 'Not verified'}
                            </span>
                            {method.is_default ? (
                              <span className="inline-flex items-center rounded-full bg-indigo-600 px-2.5 py-1 text-xs font-bold text-white">
                                Default payout method
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-500 ring-1 ring-inset ring-slate-200">
                                Standby
                              </span>
                            )}
                          </div>
                        </div>

                        {!verified && (
                          <p className="mt-3 rounded-xl bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800">
                            Payouts cannot be sent to this account until the gateway verifies it. Tap
                            “Verify account” — if it still fails, check the bank code and account number.
                          </p>
                        )}
                        {cooling && (
                          <p className="mt-3 rounded-xl bg-sky-50 px-3.5 py-2.5 text-xs leading-relaxed text-sky-800" role="status">
                            Cooling-off: payouts to this account are paused until{' '}
                            {new Date(coolingUntil).toLocaleString()} (48 hours after a bank-account change).
                          </p>
                        )}

                        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                          {!verified && !method.gateway && (
                            <>
                              <label className="sr-only" htmlFor={`verify-gateway-${method.id}`}>
                                Verify account ending {method.account_number_last4 || ''} with gateway
                              </label>
                              <select
                                id={`verify-gateway-${method.id}`}
                                value={verifyGatewayByMethod[method.id] || ''}
                                onChange={(e) => setVerifyGatewayByMethod((prev) => ({
                                  ...prev,
                                  [method.id]: e.target.value,
                                }))}
                                disabled={busyMethodId !== null}
                                className="min-h-11 rounded-full border border-slate-300 bg-white px-3.5 py-2 text-base sm:text-sm font-semibold text-slate-700 shadow-sm transition focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
                              >
                                <option value="">Choose gateway…</option>
                                <option value="paystack">Paystack</option>
                                <option value="flutterwave">Flutterwave</option>
                              </select>
                            </>
                          )}
                          {!verified && (
                            <button
                              type="button"
                              onClick={() => handleVerify(method)}
                              disabled={busyMethodId !== null
                                || (!method.gateway && !verifyGatewayByMethod[method.id])}
                              className="rounded-full bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50"
                            >
                              {busyMethodId === method.id ? 'Verifying…' : 'Verify account'}
                            </button>
                          )}
                          {confirmDeleteId !== method.id && (
                            <button
                              type="button"
                              disabled={busyMethodId !== null}
                              onClick={() => setConfirmDeleteId(method.id)}
                              className="rounded-full border border-rose-200 px-4 py-2 text-sm font-bold text-rose-700 transition hover:bg-rose-50 disabled:opacity-50"
                            >
                              Remove
                            </button>
                          )}
                        </div>

                        {confirmDeleteId === method.id && (
                          <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4">
                            <p className="text-sm font-bold text-rose-900">Remove this account?</p>
                            <p className="mt-1 text-sm text-rose-800">
                              Payouts will have nowhere to go until you add another.
                              {verified &&
                                ' Removing your last verified account also removes your bank verification, so payouts stay blocked until you verify a bank account again.'}
                            </p>
                            <label className="mt-3 block text-xs font-bold text-rose-900" htmlFor={`delete-password-${method.id}`}>
                              Current password (required to remove)
                            </label>
                            <input
                              id={`delete-password-${method.id}`}
                              type="password"
                              className={`${inputClass} max-w-sm`}
                              value={deletePassword}
                              onChange={(e) => setDeletePassword(e.target.value)}
                              autoComplete="current-password"
                            />
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => handleDelete(method)}
                                disabled={busyMethodId !== null}
                                className="rounded-full bg-rose-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-rose-700 disabled:opacity-50"
                              >
                                {busyMethodId === method.id ? 'Removing…' : 'Confirm remove'}
                              </button>
                              <button
                                type="button"
                                disabled={busyMethodId !== null}
                                onClick={() => { setConfirmDeleteId(null); setDeletePassword(''); }}
                                className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-600 transition hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="rounded-2xl border-2 border-dashed border-indigo-200 bg-indigo-50/60 p-6 text-center sm:p-8">
                  <span aria-hidden="true" className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm">
                    <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 21h18M4 18h16M6 18v-7M10 18v-7M14 18v-7M18 18v-7M12 3 3 9h18l-9-6Z" />
                    </svg>
                  </span>
                  <p className="mt-4 text-base font-bold text-slate-900">No payout bank account configured yet</p>
                  <p className="mx-auto mt-1 max-w-md text-sm text-slate-600">
                    Payouts require a verified bank account — add one below and we will verify the
                    account holder name with the gateway straight away.
                    {hasHadPayoutMethod &&
                      ' Because you had a payout account before, adding one now requires your password and payouts to it pause for 48 hours.'}
                  </p>
                  <a
                    href="#add-payout-account"
                    className="mt-4 inline-block rounded-full bg-indigo-600 px-5 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-indigo-700"
                  >
                    Add your bank account
                  </a>
                </div>
              )}

              <form
                id="add-payout-account"
                onSubmit={handleAdd}
                className="mt-5 scroll-mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
                aria-label={isChange ? 'Change payout bank account' : 'Add payout bank account'}
              >
                <div className="border-b border-slate-100 bg-gradient-to-r from-indigo-50 to-violet-50 px-5 py-4 sm:px-6">
                  <h4 className="text-base font-bold text-slate-900">
                    {isChange ? 'Add a different bank account' : 'Add payout bank account'}
                  </h4>
                  <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-600">
                    Pick your bank and enter the 10-digit account number — we fetch and verify the
                    account holder name with Paystack or Flutterwave straight away, and again when you
                    add the account. Only the last 4 digits are ever shown back to you. Payouts are only sent
                    once you are verified (phone + bank); an account the gateway cannot verify is
                    labelled Not verified and cannot receive payouts, and if you are already verified
                    it will not be saved at all.
                  </p>
                </div>

                <div className="px-5 py-5 sm:px-6">
                  {isChange && (
                    <p className="mb-4 flex gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs leading-relaxed text-amber-800" role="note">
                      <span aria-hidden="true" className="font-bold">🔒</span>
                      <span>
                        Because you have had a payout account before, adding one requires your password
                        and payouts to the new account pause for 48 hours. This protects you if someone
                        else gets into your account.
                      </span>
                    </p>
                  )}
                  {formError && (
                    <p className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-3 text-sm font-medium text-rose-800" role="alert">
                      {formError}
                    </p>
                  )}
                  {formSuccess && (
                    <p className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm font-medium text-emerald-800" role="status">
                      {formSuccess}
                    </p>
                  )}

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label htmlFor="payout-bank-select" className="text-xs font-bold text-slate-700">
                        Choose your bank
                      </label>
                      <select
                        id="payout-bank-select"
                        className={inputClass}
                        value={NIGERIAN_BANKS.find(([name, code]) => name === form.bank_name && code === form.bank_code)?.[1] || ''}
                        onChange={(e) => {
                          const bank = NIGERIAN_BANKS.find(([, code]) => code === e.target.value);
                          if (bank) {
                            setFormError(null);
                            setFormSuccess(null);
                            setForm((prev) => ({ ...prev, bank_name: bank[0], bank_code: bank[1] }));
                          }
                        }}
                      >
                        <option value="">Select a bank — we fill in the code for you</option>
                        {NIGERIAN_BANKS.map(([name, code]) => (
                          <option key={code} value={code}>{name}</option>
                        ))}
                      </select>
                      <p className="mt-1.5 text-xs text-slate-400">
                        Bank not listed? Type the name and gateway bank code manually below.
                      </p>
                    </div>
                    <div>
                      <label htmlFor="payout-bank-name" className="text-xs font-bold text-slate-700">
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
                      <label htmlFor="payout-bank-code" className="text-xs font-bold text-slate-700">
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
                      <label htmlFor="payout-account-number" className="text-xs font-bold text-slate-700">
                        Account number (10 digits)
                      </label>
                      <input
                        id="payout-account-number"
                        className={`${inputClass} tracking-widest ${accountValid ? 'border-emerald-400 focus:border-emerald-500 focus:ring-emerald-500' : ''}`}
                        value={form.account_number}
                        onChange={(e) => updateForm('account_number', e.target.value.replace(/\D/g, '').slice(0, 10))}
                        inputMode="numeric"
                        autoComplete="off"
                        placeholder="0123456789"
                        aria-describedby="payout-account-number-hint"
                        required
                      />
                      <p id="payout-account-number-hint" className={`mt-1.5 text-xs font-medium ${accountValid ? 'text-emerald-600' : 'text-slate-400'}`} role="status">
                        {accountValid
                          ? form.bank_code.trim()
                            ? `✓ 10 digits — checking the account name with ${GATEWAY_DEFS[form.gateway].name}.`
                            : '✓ 10 digits — choose your bank above and we will fetch the account name.'
                          : `${accountDigits}/10 digits entered.`}
                      </p>
                    </div>
                    <div>
                      <label htmlFor="payout-account-name" className="text-xs font-bold text-slate-700">
                        Account name
                      </label>
                      <input
                        id="payout-account-name"
                        className={`${inputClass} ${resolveState.status === 'verified' ? 'border-emerald-400 focus:border-emerald-500 focus:ring-emerald-500' : ''}`}
                        value={form.account_name}
                        onChange={(e) => updateForm('account_name', e.target.value)}
                        placeholder="Fetched automatically from your bank and account number"
                        autoComplete="off"
                        aria-describedby="payout-account-name-status"
                      />
                      <div id="payout-account-name-status" aria-live="polite">
                        {(resolveState.status === 'pending' || resolveState.status === 'resolving') && (
                          <p className="mt-1.5 text-xs font-medium text-slate-500" role="status">
                            Checking account name with {GATEWAY_DEFS[form.gateway].name}…
                          </p>
                        )}
                        {resolveState.status === 'verified' && (
                          <p className="mt-1.5 text-xs font-bold text-emerald-600" role="status">
                            ✓ Account found — holder initials: {resolveState.message} (full name confirmed when you add it)
                          </p>
                        )}
                        {resolveState.status === 'needs-password' && (
                          <p className="mt-1.5 text-xs font-medium text-amber-700" role="status">
                            Enter your current password below and we will check the account name automatically.
                          </p>
                        )}
                        {resolveState.status === 'error' && (
                          <p className="mt-1.5 text-xs font-medium text-rose-700" role="alert">
                            {resolveState.message}{' '}
                            <button
                              type="button"
                              onClick={retryResolve}
                              className="font-bold underline underline-offset-2 hover:text-rose-900"
                            >
                              Try again
                            </button>
                            <span className="block font-normal text-slate-500">
                              You can also type the name yourself — we verify it again when you add the account.
                            </span>
                          </p>
                        )}
                        {resolveState.status === 'manual' && (
                          <p className="mt-1.5 text-xs font-medium text-slate-500" role="status">
                            Name edited by hand — the gateway-verified name is used when you add the account.
                          </p>
                        )}
                        {resolveState.status === 'idle' && (
                          <p className="mt-1.5 text-xs text-slate-400">
                            Choose your bank and enter the 10-digit account number — the account name fills in automatically.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  <fieldset className="mt-5">
                    <legend className="text-xs font-bold text-slate-700">Verify with</legend>
                    <div className="mt-1.5 grid gap-3 sm:grid-cols-2">
                      {[
                        { value: 'paystack', name: 'Paystack', hint: 'Verify the account name via Paystack', ring: 'peer-checked:border-sky-500 peer-checked:bg-sky-50 peer-checked:ring-sky-200', dot: 'bg-sky-500' },
                        { value: 'flutterwave', name: 'Flutterwave', hint: 'Verify the account name via Flutterwave', ring: 'peer-checked:border-amber-500 peer-checked:bg-amber-50 peer-checked:ring-amber-200', dot: 'bg-amber-500' },
                      ].map((gw) => (
                        <label key={gw.value} className="cursor-pointer">
                          <input
                            type="radio"
                            name="payout-gateway"
                            value={gw.value}
                            checked={form.gateway === gw.value}
                            onChange={(e) => updateForm('gateway', e.target.value)}
                            className="peer sr-only"
                          />
                          <span className={`flex items-center gap-3 rounded-xl border border-slate-300 bg-white px-4 py-3 shadow-sm ring-1 ring-transparent transition peer-focus-visible:ring-indigo-500 ${gw.ring}`}>
                            <span aria-hidden="true" className={`h-2.5 w-2.5 shrink-0 rounded-full ${gw.dot}`} />
                            <span>
                              <span className="block text-sm font-bold text-slate-900">{gw.name}</span>
                              <span className="block text-xs text-slate-500">{gw.hint}</span>
                            </span>
                            {form.gateway === gw.value && (
                              <span aria-hidden="true" className="ml-auto font-bold text-indigo-600">✓</span>
                            )}
                          </span>
                        </label>
                      ))}
                    </div>
                  </fieldset>

                  {(
                    <div className="mt-5 max-w-md">
                      <label htmlFor="payout-current-password" className="text-xs font-bold text-slate-700">
                        {isChange
                          ? 'Current password (required to change payout account)'
                          : 'Current password (required to check the account name)'}
                      </label>
                      <input
                        id="payout-current-password"
                        type="password"
                        className={inputClass}
                        value={form.current_password}
                        onChange={(e) => updateForm('current_password', e.target.value)}
                        autoComplete="current-password"
                        required={isChange}
                      />
                    </div>
                  )}

                  <label className="mt-5 flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                    <span>
                      <span className="block text-sm font-bold text-slate-900">Make this the default payout account</span>
                      <span className="block text-xs text-slate-500">Settlements are paid to your default account.</span>
                    </span>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={form.is_default}
                      onChange={(e) => updateForm('is_default', e.target.checked)}
                      className="h-5 w-5 shrink-0 accent-indigo-600"
                    />
                  </label>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="mt-5 w-full rounded-full bg-gradient-to-r from-indigo-600 to-violet-600 px-6 py-3 text-sm font-bold text-white shadow-md transition hover:from-indigo-700 hover:to-violet-700 disabled:opacity-50 sm:w-auto"
                  >
                    {submitting ? 'Adding…' : 'Add bank account'}
                  </button>
                </div>
              </form>
            </>
          )}
        </section>

        <section aria-label="Security and support" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
          <h3 className="text-sm font-bold text-slate-900">Security &amp; support</h3>
          <ul className="mt-3 grid gap-3 text-xs leading-relaxed text-slate-600 sm:grid-cols-3">
            <li className="rounded-xl bg-slate-50 px-3.5 py-3">
              <span className="block font-bold text-slate-900">Only last 4 digits shown</span>
              Your full account number is never displayed back, and no secrets are ever shown.
            </li>
            <li className="rounded-xl bg-slate-50 px-3.5 py-3">
              <span className="block font-bold text-slate-900">Password + 48-hour pause</span>
              Changing or removing a payout account needs your password, and payouts to a new
              account pause for 48 hours.
            </li>
            <li className="rounded-xl bg-slate-50 px-3.5 py-3">
              <span className="block font-bold text-slate-900">Gateway onboarding</span>
              Eventiq pays out through Paystack and Flutterwave — there is no Stripe Connect
              account to link. Gateway subaccounts are configured through Eventiq onboarding
              (support@eventiq.com); your payout bank account above is managed by you.
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
