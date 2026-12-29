import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  confirmPhoneCode,
  formatSalesCap,
  getMyVerification,
  onboardingErrorMessage,
  requestPhoneCode,
  submitBankVerification,
  submitBusinessVerification,
  submitIdentityVerification,
  tierLabel,
  verificationStatusLabel,
} from '../services/organizerOnboardingApi';
import { ORGANIZER_DASHBOARD_PATH } from '../utils/organizerEntry';

const inputClass =
  'w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30';
const labelClass = 'block text-xs font-semibold text-slate-700';
const primaryBtnClass =
  'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:opacity-50';

const StepBadge = ({ done, label }) => (
  <span
    className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${
      done
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
        : 'border-amber-200 bg-amber-50 text-amber-700'
    }`}
  >
    {label}: {done ? 'Verified' : 'Not verified'}
  </span>
);

/**
 * Organizer verification: phone OTP + bank account name match.
 * Payouts unlock only when the API reports payoutEligible — this page
 * never claims eligibility the server has not granted.
 */
const OrganizerVerificationPage = () => {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneError, setPhoneError] = useState('');
  const [phoneNotice, setPhoneNotice] = useState('');

  const [bank, setBank] = useState({
    gateway: 'paystack',
    bankCode: '',
    accountNumber: '',
    accountName: '',
    currentPassword: '',
  });
  const [identity, setIdentity] = useState({ type: 'bvn', number: '', legalName: '', dateOfBirth: '' });
  const [identityBusy, setIdentityBusy] = useState(false);
  const [identityError, setIdentityError] = useState('');
  const [identityNotice, setIdentityNotice] = useState('');
  const [business, setBusiness] = useState({
    businessName: '', businessType: '', cacNumber: '', tin: '', registeredAddress: '', directors: '',
  });
  const [businessBusy, setBusinessBusy] = useState(false);
  const [businessError, setBusinessError] = useState('');
  const [businessNotice, setBusinessNotice] = useState('');

  const [bankBusy, setBankBusy] = useState(false);
  const [bankError, setBankError] = useState('');
  const [bankNotice, setBankNotice] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setStatus(await getMyVerification());
    } catch (err) {
      setLoadError(onboardingErrorMessage(
        err,
        'Could not load your verification status. Please try again.',
      ));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const handleRequestCode = async (e) => {
    e.preventDefault();
    setPhoneBusy(true);
    setPhoneError('');
    setPhoneNotice('');
    try {
      const result = await requestPhoneCode(phone.trim());
      setCodeSent(true);
      setPhoneNotice(result?.message || 'We sent a verification code to your phone. Enter it below.');
    } catch (err) {
      setPhoneError(onboardingErrorMessage(
        err,
        'Could not send a verification code. Please try again.',
      ));
    } finally {
      setPhoneBusy(false);
    }
  };

  const handleConfirmCode = async (e) => {
    e.preventDefault();
    setPhoneBusy(true);
    setPhoneError('');
    setPhoneNotice('');
    try {
      await confirmPhoneCode(phone.trim(), code.trim());
      setPhoneNotice('Phone number verified.');
      setCode('');
      await load();
    } catch (err) {
      setPhoneError(onboardingErrorMessage(
        err,
        'That code could not be confirmed. Check it and try again.',
      ));
    } finally {
      setPhoneBusy(false);
    }
  };

  const handleBankSubmit = async (e) => {
    e.preventDefault();
    setBankBusy(true);
    setBankError('');
    setBankNotice('');
    try {
      const result = await submitBankVerification({
        gateway: bank.gateway,
        bankCode: bank.bankCode.trim(),
        accountNumber: bank.accountNumber.trim(),
        accountName: bank.accountName.trim(),
        currentPassword: bank.currentPassword || undefined,
      });
      setBankNotice(result?.message || 'Bank account verified.');
      await load();
    } catch (err) {
      setBankError(onboardingErrorMessage(
        err,
        'Bank account could not be verified. Check the details and try again.',
      ));
    } finally {
      setBankBusy(false);
    }
  };

  const handleIdentitySubmit = async (e) => {
    e.preventDefault();
    setIdentityBusy(true); setIdentityError(''); setIdentityNotice('');
    try {
      const result = await submitIdentityVerification({
        type: identity.type, number: identity.number.trim(),
        legalName: identity.legalName.trim(), dateOfBirth: identity.dateOfBirth,
      });
      setIdentity((prev) => ({ ...prev, number: '' }));
      setIdentityNotice(result?.message || 'Identity verified.');
      await load();
    } catch (err) {
      setIdentityError(onboardingErrorMessage(err, 'Identity could not be verified. Check the details and try again.'));
    } finally { setIdentityBusy(false); }
  };

  const handleBusinessSubmit = async (e) => {
    e.preventDefault();
    setBusinessBusy(true); setBusinessError(''); setBusinessNotice('');
    try {
      const result = await submitBusinessVerification({
        businessName: business.businessName.trim(),
        businessType: business.businessType.trim() || undefined,
        cacNumber: business.cacNumber.trim(),
        tin: business.tin.trim(),
        registeredAddress: business.registeredAddress.trim() || undefined,
        directors: business.directors.split(',').map((d) => d.trim()).filter(Boolean),
      });
      setBusiness((prev) => ({ ...prev, cacNumber: '', tin: '' }));
      setBusinessNotice(result?.message || 'Business verified.');
      await load();
    } catch (err) {
      setBusinessError(onboardingErrorMessage(err, 'Business could not be verified. Check the details and try again.'));
    } finally { setBusinessBusy(false); }
  };

  const verificationStatus = String(status?.verificationStatus || '').toLowerCase();
  const isVerified = verificationStatus === 'verified';
  const reasons = Array.isArray(status?.reasons) ? status.reasons.filter(Boolean) : [];
  // Backend conveys fraud hold via reasons: ['fraud_hold'] (status stays
  // verified/unverified), so check both shapes.
  const isBlocked = verificationStatus === 'fraud_hold' || verificationStatus === 'revoked'
    || reasons.includes('fraud_hold');
  const salesCap = formatSalesCap(status?.salesCapMinor, status?.currency || 'NGN');
  const reasonLabel = (reason) => ({
    phone_not_verified: 'Verify your phone number below.',
    bank_not_verified: 'Verify a bank account in your name below.',
    fraud_hold: 'Your organizer account is on fraud hold — payouts are blocked until the EventIQ team clears it.',
    identity_not_verified: 'Verify your BVN or NIN below to reach Tier 2 and raise your payout limit.',
    kyb_not_verified: 'Complete business verification (CAC + TIN) below to reach Tier 3.',
    aml_review_pending: 'Compliance screening is under review — payouts are paused until it clears.',
    aml_hit: 'Compliance screening needs attention — contact support.',
  }[reason] || String(reason).replace(/_/g, ' '));

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 md:py-12">
      <Link
        to={ORGANIZER_DASHBOARD_PATH}
        className="inline-flex min-h-[44px] items-center text-sm font-semibold text-indigo-600 hover:underline"
      >
        ← Organizer dashboard
      </Link>
      <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-slate-900">
        Organizer verification
      </h1>
      <p className="mt-3 text-sm leading-6 text-slate-600">
        Verify your phone number and a bank account in your name to unlock
        payouts and lift the Tier 0 sales cap.
      </p>

      {loading ? (
        <div className="mt-8 rounded-xl border border-slate-200 bg-white p-6 shadow-sm" role="status">
          <p className="text-sm text-slate-600">Loading your verification status…</p>
        </div>
      ) : loadError ? (
        <div className="mt-8 rounded-xl border border-red-200 bg-red-50 p-6" role="alert">
          <p className="text-sm font-medium text-red-700">{loadError}</p>
          <button type="button" onClick={() => void load()} className={`${primaryBtnClass} mt-4`}>
            Retry
          </button>
        </div>
      ) : status && (
        <>
          <section
            aria-label="Verification status"
            className="mt-8 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-bold ${
                  isVerified
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : isBlocked
                      ? 'border-red-200 bg-red-50 text-red-700'
                      : 'border-amber-200 bg-amber-50 text-amber-700'
                }`}
              >
                {verificationStatusLabel(status.verificationStatus)}
              </span>
              <StepBadge done={Boolean(status.phoneVerified)} label="Phone" />
              <StepBadge done={Boolean(status.bankVerified)} label="Bank account" />
              <StepBadge done={Boolean(status.identityVerified)} label="Identity (BVN/NIN)" />
              <StepBadge done={Boolean(status.kybVerified)} label="Business (KYB)" />
              {status.tier != null && (
                <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
                  {status.tierLabel || tierLabel(status.tier)}
                </span>
              )}
            </div>

            <dl className="mt-5 space-y-2 text-sm text-slate-600">
              <div className="flex flex-wrap gap-x-2">
                <dt className="font-semibold text-slate-900">Payouts:</dt>
                <dd>
                  {status.payoutEligible
                    ? 'Eligible — ticket money can be paid out to your verified bank account.'
                    : 'Not eligible yet — payouts unlock once verification is complete.'}
                </dd>
              </div>
              {salesCap && !isVerified && (
                <div className="flex flex-wrap gap-x-2">
                  <dt className="font-semibold text-slate-900">Sales cap:</dt>
                  <dd>{salesCap} until you are verified.</dd>
                </div>
              )}
              <div className="flex flex-wrap gap-x-2">
                <dt className="font-semibold text-slate-900">Single-payout limit:</dt>
                <dd>{status.payoutLimitMinor == null ? 'No platform limit at your tier.'
                  : formatSalesCap(status.payoutLimitMinor, status.currency || 'NGN')}</dd>
              </div>
              {status.nextStep && (
                <div className="flex flex-wrap gap-x-2">
                  <dt className="font-semibold text-slate-900">Next step:</dt>
                  <dd>{String(status.nextStep).replace(/_/g, ' ')}</dd>
                </div>
              )}
              {status.verifiedAt && (
                <div className="flex flex-wrap gap-x-2">
                  <dt className="font-semibold text-slate-900">Verified on:</dt>
                  <dd>{new Date(status.verifiedAt).toLocaleDateString('en-NG', { dateStyle: 'medium' })}</dd>
                </div>
              )}
            </dl>

            {reasons.length > 0 && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3" role="alert">
                <p className="text-sm font-semibold text-amber-800">What still needs attention</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-amber-800">
                  {reasons.map((reason) => (
                    <li key={String(reason)}>{reasonLabel(reason)}</li>
                  ))}
                </ul>
              </div>
            )}

            {isVerified && (
              <p className="mt-4 text-sm font-medium text-emerald-700" role="status">
                You are verified{status.payoutEligible ? ' and eligible for payouts.' : '.'}
              </p>
            )}
            {isBlocked && (
              <p className="mt-4 text-sm text-red-700" role="alert">
                Verification is blocked by the EventIQ team. You cannot
                complete these steps until the block is cleared — see the
                reasons above, or contact us via the{' '}
                <Link to="/help" className="font-semibold underline">help center</Link>.
              </p>
            )}
          </section>

          {!isVerified && !isBlocked && !status.phoneVerified && (
            <section
              aria-label="Verify your phone number"
              className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
            >
              <h2 className="text-lg font-bold text-slate-900">1. Verify your phone number</h2>
              <p className="mt-1 text-sm text-slate-600">
                We will text a one-time code to this number.
              </p>
              <form onSubmit={handleRequestCode} className="mt-4 space-y-3">
                <div>
                  <label htmlFor="verification-phone" className={labelClass}>Phone number</label>
                  <input
                    id="verification-phone"
                    type="tel"
                    autoComplete="tel"
                    required
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="e.g. 0803 123 4567"
                    className={`${inputClass} mt-1`}
                  />
                </div>
                <button type="submit" disabled={phoneBusy || !phone.trim()} className={primaryBtnClass}>
                  {phoneBusy ? 'Sending…' : codeSent ? 'Resend code' : 'Send code'}
                </button>
              </form>

              {codeSent && (
                <form onSubmit={handleConfirmCode} className="mt-5 space-y-3 border-t border-slate-100 pt-5">
                  <div>
                    <label htmlFor="verification-code" className={labelClass}>Verification code</label>
                    <input
                      id="verification-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="Code from the SMS"
                      className={`${inputClass} mt-1`}
                    />
                  </div>
                  <button type="submit" disabled={phoneBusy || !code.trim()} className={primaryBtnClass}>
                    {phoneBusy ? 'Confirming…' : 'Confirm code'}
                  </button>
                </form>
              )}
              {phoneNotice && (
                <p className="mt-4 text-sm font-medium text-emerald-700" role="status">{phoneNotice}</p>
              )}
              {phoneError && (
                <p className="mt-4 text-sm font-medium text-red-700" role="alert">{phoneError}</p>
              )}
            </section>
          )}

          {!isVerified && !isBlocked && !status.bankVerified && (
            <section
              aria-label="Verify your bank account"
              className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6"
            >
              <h2 className="text-lg font-bold text-slate-900">2. Verify your bank account</h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                Payouts go to this account, so the name on the bank account
                must match the name on your EventIQ account. If the names do
                not match, verification is rejected and no payout account is
                saved.
              </p>
              <form onSubmit={handleBankSubmit} className="mt-4 space-y-4">
                <div>
                  <label htmlFor="verification-gateway" className={labelClass}>Payment gateway</label>
                  <select
                    id="verification-gateway"
                    value={bank.gateway}
                    onChange={(e) => setBank((prev) => ({ ...prev, gateway: e.target.value }))}
                    className={`${inputClass} mt-1`}
                  >
                    <option value="paystack">Paystack</option>
                    <option value="flutterwave">Flutterwave</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="verification-bank-code" className={labelClass}>Bank code</label>
                  <input
                    id="verification-bank-code"
                    type="text"
                    inputMode="numeric"
                    required
                    value={bank.bankCode}
                    onChange={(e) => setBank((prev) => ({ ...prev, bankCode: e.target.value }))}
                    placeholder="Gateway bank code, e.g. 058 for GTBank"
                    aria-describedby="verification-bank-code-help"
                    className={`${inputClass} mt-1`}
                  />
                  <p id="verification-bank-code-help" className="mt-1 text-xs text-slate-500">
                    The numeric code your gateway uses for your bank (for
                    example, GTBank is 058 on Paystack). If you are not sure,
                    check your bank or gateway documentation — a wrong code
                    will fail verification.
                  </p>
                </div>
                <div>
                  <label htmlFor="verification-account-number" className={labelClass}>Account number</label>
                  <input
                    id="verification-account-number"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    required
                    value={bank.accountNumber}
                    onChange={(e) => setBank((prev) => ({ ...prev, accountNumber: e.target.value }))}
                    placeholder="10-digit account number"
                    className={`${inputClass} mt-1`}
                  />
                </div>
                <div>
                  <label htmlFor="verification-account-name" className={labelClass}>
                    Account name (must match your EventIQ account name)
                  </label>
                  <input
                    id="verification-account-name"
                    type="text"
                    autoComplete="name"
                    required
                    value={bank.accountName}
                    onChange={(e) => setBank((prev) => ({ ...prev, accountName: e.target.value }))}
                    placeholder="Name exactly as it appears on the bank account"
                    className={`${inputClass} mt-1`}
                  />
                </div>
                <div>
                  <label htmlFor="verification-current-password" className={labelClass}>
                    Current password (only if replacing an existing payout account)
                  </label>
                  <input
                    id="verification-current-password"
                    type="password"
                    autoComplete="current-password"
                    value={bank.currentPassword}
                    onChange={(e) => setBank((prev) => ({ ...prev, currentPassword: e.target.value }))}
                    placeholder="Leave blank for first-time verification"
                    className={`${inputClass} mt-1`}
                  />
                </div>
                <button type="submit" disabled={bankBusy} className={primaryBtnClass}>
                  {bankBusy ? 'Verifying…' : 'Verify bank account'}
                </button>
              </form>
              {bankNotice && (
                <p className="mt-4 text-sm font-medium text-emerald-700" role="status">{bankNotice}</p>
              )}
              {bankError && (
                <p className="mt-4 text-sm font-medium text-red-700" role="alert">{bankError}</p>
              )}
            </section>
          )}

          {isVerified && !isBlocked && !status.identityVerified && (
            <section aria-label="Verify your identity" className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <h2 className="text-lg font-bold text-slate-900">Tier 2 — Verify your identity (BVN or NIN)</h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                Raises your single-payout limit. Your number is checked with our
                licensed verification provider and is never stored by EventIQ —
                only the last 4 digits and a secure hash are kept. By submitting
                you consent to this check.
              </p>
              <form onSubmit={handleIdentitySubmit} className="mt-4 space-y-4">
                <div>
                  <label htmlFor="identity-type" className={labelClass}>Document type</label>
                  <select id="identity-type" value={identity.type}
                    onChange={(e) => setIdentity((p) => ({ ...p, type: e.target.value }))}
                    className={`${inputClass} mt-1`}>
                    <option value="bvn">BVN</option>
                    <option value="nin">NIN</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="identity-number" className={labelClass}>{identity.type.toUpperCase()} (11 digits)</label>
                  <input id="identity-number" type="text" inputMode="numeric" autoComplete="off" required
                    value={identity.number}
                    onChange={(e) => setIdentity((p) => ({ ...p, number: e.target.value }))}
                    className={`${inputClass} mt-1`} />
                </div>
                <div>
                  <label htmlFor="identity-legal-name" className={labelClass}>Legal name (as on the document)</label>
                  <input id="identity-legal-name" type="text" autoComplete="name" required
                    value={identity.legalName}
                    onChange={(e) => setIdentity((p) => ({ ...p, legalName: e.target.value }))}
                    className={`${inputClass} mt-1`} />
                </div>
                <div>
                  <label htmlFor="identity-dob" className={labelClass}>Date of birth</label>
                  <input id="identity-dob" type="date" required value={identity.dateOfBirth}
                    onChange={(e) => setIdentity((p) => ({ ...p, dateOfBirth: e.target.value }))}
                    className={`${inputClass} mt-1`} />
                </div>
                <button type="submit" disabled={identityBusy} className={primaryBtnClass}>
                  {identityBusy ? 'Verifying…' : 'Verify identity'}
                </button>
              </form>
              {identityNotice && <p className="mt-4 text-sm font-medium text-emerald-700" role="status">{identityNotice}</p>}
              {identityError && <p className="mt-4 text-sm font-medium text-red-700" role="alert">{identityError}</p>}
            </section>
          )}

          {isVerified && !isBlocked && status.identityVerified && !status.kybVerified && (
            <section aria-label="Verify your business" className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <h2 className="text-lg font-bold text-slate-900">Tier 3 — Verify your business (KYB)</h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                CAC registration + TIN, with directors screened for compliance.
                Removes the platform payout limit. CAC/TIN numbers are checked
                with our provider and never stored in full. By submitting you
                consent to this check.
              </p>
              <form onSubmit={handleBusinessSubmit} className="mt-4 space-y-4">
                {[
                  ['businessName', 'Registered business name', 'text'],
                  ['businessType', 'Business type (e.g. limited company)', 'text'],
                  ['cacNumber', 'CAC RC number', 'text'],
                  ['tin', 'TIN (tax identification number)', 'text'],
                  ['registeredAddress', 'Registered address', 'text'],
                  ['directors', 'Directors (comma-separated names)', 'text'],
                ].map(([field, label, type]) => (
                  <div key={field}>
                    <label htmlFor={`kyb-${field}`} className={labelClass}>{label}</label>
                    <input id={`kyb-${field}`} type={type} autoComplete="off"
                      required={['businessName', 'cacNumber', 'tin'].includes(field)}
                      value={business[field]}
                      onChange={(e) => setBusiness((p) => ({ ...p, [field]: e.target.value }))}
                      className={`${inputClass} mt-1`} />
                  </div>
                ))}
                <button type="submit" disabled={businessBusy} className={primaryBtnClass}>
                  {businessBusy ? 'Verifying…' : 'Verify business'}
                </button>
              </form>
              {businessNotice && <p className="mt-4 text-sm font-medium text-emerald-700" role="status">{businessNotice}</p>}
              {businessError && <p className="mt-4 text-sm font-medium text-red-700" role="alert">{businessError}</p>}
            </section>
          )}

          {!isVerified && !isBlocked && status.phoneVerified && status.bankVerified && (
            <p className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800" role="status">
              Both steps are done. Your verification is being reviewed —
              payouts unlock once the status above shows Verified.
            </p>
          )}
        </>
      )}
    </div>
  );
};

export default OrganizerVerificationPage;
