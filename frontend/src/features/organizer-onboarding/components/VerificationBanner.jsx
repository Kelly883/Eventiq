import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getMyVerification,
  verificationStatusLabel,
} from '../services/organizerOnboardingApi';
import { ORGANIZER_VERIFICATION_PATH } from '../utils/organizerEntry';

/**
 * Organizer-dashboard banner shown until verification completes.
 * Verified + payout-eligible organizers see nothing. A failed status
 * check is shown as unavailable with a retry — never as "verified"
 * and never silently hidden.
 */
const VerificationBanner = () => {
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setStatus(await getMyVerification());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (failed) {
    return (
      <div
        role="alert"
        className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-3xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 shadow-sm"
      >
        <span>Could not check your verification status.</span>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex min-h-[44px] items-center font-semibold text-indigo-600 hover:underline"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!status) {
    return (
      <div className="mt-6 h-[52px] animate-pulse rounded-3xl border border-slate-200 bg-white shadow-sm" role="status" aria-label="Checking verification status" />
    );
  }
  const verificationStatus = String(status.verificationStatus || '').toLowerCase();
  if (verificationStatus === 'verified' && status.payoutEligible) return null;

  const blocked = verificationStatus === 'fraud_hold' || verificationStatus === 'revoked'
    || (Array.isArray(status.reasons) && status.reasons.includes('fraud_hold'));

  return (
    <div
      role="alert"
      className={`mt-6 flex flex-wrap items-center justify-between gap-3 rounded-3xl border px-4 py-3 shadow-sm ${
        blocked
          ? 'border-red-200 bg-red-50 text-red-800'
          : 'border-amber-200 bg-amber-50 text-amber-900'
      }`}
    >
      <p className="min-w-0 text-sm">
        <span className="font-bold">{verificationStatusLabel(status.verificationStatus)}.</span>{' '}
        {blocked
          ? 'Payouts are blocked until the EventIQ team clears this. See your verification page for the reasons.'
          : 'Verify to unlock payouts and lift the Tier 0 sales cap.'}
      </p>
      <Link
        to={ORGANIZER_VERIFICATION_PATH}
        className={`inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors ${
          blocked ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'
        }`}
      >
        {blocked ? 'View verification status' : 'Verify to unlock payouts'}
      </Link>
    </div>
  );
};

export default VerificationBanner;
