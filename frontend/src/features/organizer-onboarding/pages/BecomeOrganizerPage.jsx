import React, { useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthContext } from '../../auth/context/AuthContext';
import { showToast } from '../../../lib/api';
import {
  becomeOrganizer,
  onboardingErrorMessage,
} from '../services/organizerOnboardingApi';
import {
  CREATE_EVENT_PATH,
  ORGANIZER_DASHBOARD_PATH,
  isOrganizerUser,
} from '../utils/organizerEntry';

/**
 * Onboarding confirmation for signed-in non-organizers.
 * Guests never see this page: the route is ProtectedRoute-guarded, so
 * they are sent to login with a return path back here. Existing
 * organizers are forwarded to where they were heading.
 */
const BecomeOrganizerPage = () => {
  const { user, refreshAuth, organizerId } = useAuthContext();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  // Organizer role with no profile row yet must be able to finish setup
  // here (POST /organizers/become is idempotent); only redirect when a
  // profile actually exists.
  if (isOrganizerUser(user) && organizerId) {
    const target = searchParams.get('intent') === 'create'
      ? CREATE_EVENT_PATH
      : ORGANIZER_DASHBOARD_PATH;
    return <Navigate to={target} replace />;
  }

  const handleConfirm = async () => {
    setSubmitting(true);
    setError('');
    try {
      const result = await becomeOrganizer();
      // Roles changed server-side; refresh so guards/nav see 'organizer'
      // before landing on the organizer dashboard.
      await refreshAuth();
      showToast(
        'You are now an organizer',
        result?.message || 'Your organizer account is ready. Verify to unlock payouts.',
        'success',
      );
      navigate(searchParams.get('intent') === 'create' ? CREATE_EVENT_PATH : ORGANIZER_DASHBOARD_PATH, { replace: true });
    } catch (err) {
      setError(onboardingErrorMessage(
        err,
        'Could not set up your organizer account. Please try again.',
      ));
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 md:py-12">
      <p className="text-xs font-bold uppercase tracking-wider text-indigo-600">
        Sell tickets on EventIQ
      </p>
      <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-slate-900">
        Become an organizer
      </h1>
      <p className="mt-3 text-sm leading-6 text-slate-600">
        You can start selling tickets straight away as a Tier 0 organizer.
        A few limits apply until you verify your phone number and bank
        account:
      </p>

      <ul className="mt-6 space-y-3">
        <li className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-sm font-semibold text-slate-900">First event is admin-reviewed</p>
          <p className="mt-1 text-sm text-slate-600">
            Your first published event is checked by the EventIQ team before
            it goes on sale. It will show as “Pending admin review” until
            it is approved.
          </p>
        </li>
        <li className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-sm font-semibold text-slate-900">₦500,000 sales cap</p>
          <p className="mt-1 text-sm text-slate-600">
            Tier 0 organizers can sell up to ₦500,000 in tickets. Verifying
            lifts this cap.
          </p>
        </li>
        <li className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-sm font-semibold text-slate-900">Payouts after verification</p>
          <p className="mt-1 text-sm text-slate-600">
            Ticket money is paid out only after you verify your phone
            number and a bank account in your name. You can verify right
            after creating your organizer account.
          </p>
        </li>
      </ul>

      {error && (
        <div role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <button
          type="button"
          onClick={handleConfirm}
          disabled={submitting}
          className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-indigo-700 disabled:opacity-50"
        >
          {submitting ? 'Setting up…' : 'Create my organizer account'}
        </button>
        <Link
          to="/dashboard"
          className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
        >
          Not now
        </Link>
      </div>
      <p className="mt-4 text-xs text-slate-500">
        Your attendee account, tickets and favorites stay exactly as they
        are — this only adds organizer access. After setup, verify from
        the organizer dashboard to unlock payouts, or set up your public
        organizer profile there.
      </p>
    </div>
  );
};

export default BecomeOrganizerPage;
