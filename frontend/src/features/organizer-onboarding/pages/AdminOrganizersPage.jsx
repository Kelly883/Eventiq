import React, { useCallback, useEffect, useState } from 'react';
import {
  adminOrganizerVerificationAction,
  listAdminOrganizers,
  listAdminVerificationChecks,
  reviewAdminVerificationCheck,
  tierLabel,
  onboardingErrorMessage,
  verificationStatusLabel,
} from '../services/organizerOnboardingApi';
import { AdminPageHeader } from '../../admin/components/common/AdminPageHeader';

const ACTIONS = [
  { action: 'revoke', label: 'Revoke verification', confirmLabel: 'Confirm revoke' },
  { action: 'fraud_hold', label: 'Place fraud hold', confirmLabel: 'Confirm fraud hold' },
  { action: 'clear_fraud_hold', label: 'Clear fraud hold', confirmLabel: 'Confirm clear fraud hold' },
  { action: 'rescreen_aml', label: 'Rescreen AML', confirmLabel: 'Confirm AML rescreen' },
  { action: 'revoke_identity', label: 'Revoke identity (Tier 2)', confirmLabel: 'Confirm revoke identity' },
  { action: 'revoke_kyb', label: 'Revoke business (Tier 3)', confirmLabel: 'Confirm revoke business' },
];

const organizerStatus = (organizer) =>
  String(organizer?.verificationStatus ?? organizer?.verification_status ?? organizer?.status ?? '')
    .toLowerCase();

const isFraudHold = (organizer) =>
  organizerStatus(organizer) === 'fraud_hold'
  || Boolean(organizer?.fraudHold ?? organizer?.fraud_hold);

const organizerName = (organizer) =>
  organizer?.displayName || organizer?.display_name || organizer?.name
  || organizer?.user?.name || `Organizer #${organizer?.id}`;

const availableActions = (organizer) => {
  const status = organizerStatus(organizer);
  return ACTIONS.filter(({ action }) => {
    if (action === 'clear_fraud_hold') return isFraudHold(organizer);
    if (action === 'fraud_hold') return !isFraudHold(organizer);
    if (action === 'revoke') return status !== 'revoked';
    if (action === 'revoke_identity') return organizer.kycStatus === 'verified';
    if (action === 'revoke_kyb') return organizer.kybStatus === 'verified';
    return true;
  });
};

/**
 * Admin organizer verification list: status/fraud-hold visibility plus
 * revoke / fraud-hold / clear actions, each requiring a reason and an
 * explicit confirm step (inline, not window.prompt).
 */
const AdminOrganizersPage = () => {
  const [organizers, setOrganizers] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [pending, setPending] = useState(null); // { id, action, label, confirmLabel }
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [checks, setChecks] = useState([]);
  const [checkReason, setCheckReason] = useState({});
  const [checkBusy, setCheckBusy] = useState(null);
  const [checksError, setChecksError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setOrganizers(await listAdminOrganizers());
      try {
        setChecks(await listAdminVerificationChecks('manual_review'));
        setChecksError('');
      } catch (err) {
        // Never present a failed load as "no checks awaiting review".
        setChecksError(onboardingErrorMessage(err, 'Could not load verification checks awaiting review.'));
      }
    } catch (err) {
      setLoadError(onboardingErrorMessage(
        err,
        'Could not load organizers. Please try again.',
      ));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const startAction = (organizer, actionDef) => {
    setPending({ id: organizer.id, name: organizerName(organizer), ...actionDef });
    setReason('');
    setActionError('');
    setNotice('');
  };

  const confirmAction = async (e) => {
    e.preventDefault();
    if (!pending || !reason.trim() || busy) return;
    setBusy(true);
    setActionError('');
    try {
      const result = await adminOrganizerVerificationAction(
        pending.id,
        pending.action,
        reason.trim(),
      );
      setNotice(result?.message || `${pending.label} applied to ${pending.name}.`);
      setPending(null);
      setReason('');
      await load();
    } catch (err) {
      setActionError(onboardingErrorMessage(
        err,
        'That action could not be applied. Please try again.',
      ));
    } finally {
      setBusy(false);
    }
  };

  const decideCheck = async (check, decision) => {
    if (checkBusy != null) return;
    const reason = (checkReason[check.id] || '').trim();
    if (!reason) { setActionError('A reason is required to decide a verification check.'); return; }
    if (!window.confirm(`${decision === 'approve' ? 'Approve' : 'Reject'} this ${check.type} check for ${check.organizerName || `Organizer #${check.organizerId}`}? The decision and reason are recorded for audit.`)) return;
    setCheckBusy(check.id); setActionError('');
    try {
      const result = await reviewAdminVerificationCheck(check.organizerId, check.id, decision, reason);
      setNotice(result?.message || `Check ${decision}d.`);
      await load();
    } catch (err) {
      setActionError(onboardingErrorMessage(err, 'That check could not be decided.'));
    } finally { setCheckBusy(null); }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <AdminPageHeader
        icon="🎟️"
        title="Organizers"
        subtitle="Verification status for every organizer. Revoking verification or placing a fraud hold blocks payouts until it is cleared."
      />

      {notice && (
        <p className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700" role="status">
          {notice}
        </p>
      )}
      {actionError && (
        <p className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700" role="alert">
          {actionError}
        </p>
      )}

      {loading ? (
        <p className="mt-6 text-sm text-slate-600" role="status">Loading organizers…</p>
      ) : loadError ? (
        <div className="mt-6" role="alert">
          <p className="text-sm font-medium text-red-700">{loadError}</p>
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Retry
          </button>
        </div>
      ) : !organizers || organizers.length === 0 ? (
        <p className="mt-6 text-sm text-slate-600">
          No organizers yet. When someone becomes an organizer, they will
          appear here with their verification status.
        </p>
      ) : (
        <ul className="mt-6 divide-y divide-slate-100">
          {organizers.map((organizer) => {
            const status = organizerStatus(organizer);
            const fraudHold = isFraudHold(organizer);
            const isPendingHere = pending && String(pending.id) === String(organizer.id);
            return (
              <li key={organizer.id} className="py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-slate-900">
                      {organizerName(organizer)}
                    </p>
                    {(organizer.email || organizer.user?.email) && (
                      <p className="break-all text-xs text-slate-500">
                        {organizer.email || organizer.user?.email}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${
                          status === 'verified'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : fraudHold || status === 'revoked'
                              ? 'border-red-200 bg-red-50 text-red-700'
                              : 'border-amber-200 bg-amber-50 text-amber-700'
                        }`}
                      >
                        {verificationStatusLabel(status || organizer.verificationStatus)}
                      </span>
                      {fraudHold && status !== 'fraud_hold' && (
                        <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700">
                          Fraud hold
                        </span>
                      )}
                      {organizer.tier != null && (
                        <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
                          {tierLabel(organizer.tier)}
                        </span>
                      )}
                      {organizer.amlStatus && organizer.amlStatus !== 'not_screened' && (
                        <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${organizer.amlStatus === 'clear' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
                          AML: {organizer.amlStatus}
                        </span>
                      )}
                      {organizer.payoutEligible != null && (
                        <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600">
                          Payouts: {organizer.payoutEligible ? 'eligible' : 'not eligible'}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {availableActions(organizer).map((actionDef) => (
                      <button
                        key={actionDef.action}
                        type="button"
                        onClick={() => startAction(organizer, actionDef)}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
                      >
                        {actionDef.label}
                      </button>
                    ))}
                  </div>
                </div>

                {isPendingHere && (
                  <form
                    onSubmit={confirmAction}
                    className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4"
                  >
                    <p className="text-sm font-semibold text-amber-900">
                      {pending.label} — {pending.name}?
                    </p>
                    <label
                      htmlFor={`organizer-action-reason-${organizer.id}`}
                      className="mt-3 block text-xs font-semibold text-slate-700"
                    >
                      Reason (required, recorded for audit)
                    </label>
                    <textarea
                      id={`organizer-action-reason-${organizer.id}`}
                      required
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={3}
                      placeholder="Why is this action being taken?"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                    />
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="submit"
                        disabled={busy || !reason.trim()}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
                      >
                        {busy ? 'Applying…' : pending.confirmLabel}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => { setPending(null); setReason(''); }}
                        className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {checksError && (
        <div className="mt-8 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700" role="alert">
          {checksError}{' '}
          <button type="button" className="inline-flex min-h-[44px] items-center font-semibold underline" onClick={() => void load()}>Retry</button>
        </div>
      )}
      {checks.length > 0 && (
        <section aria-label="Verification checks awaiting review" className="mt-8 border-t border-slate-100 pt-6">
          <h2 className="text-base font-bold text-slate-900">KYC/KYB/AML checks awaiting review ({checks.length})</h2>
          <ul className="mt-4 space-y-4">
            {checks.map((check) => (
              <li key={check.id} className="rounded-lg border border-amber-200 bg-amber-50 p-4">
                <p className="text-sm font-semibold text-slate-900">
                  {check.type} — {check.organizerName || `Organizer #${check.organizerId}`}
                  {check.subjectLast4 ? ` · ••••${check.subjectLast4}` : ''}
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Provider: {check.provider} · Result: {check.resultCode || check.status}
                  {check.riskLevel ? ` · Risk: ${check.riskLevel}` : ''}
                  {check.metadata?.business_name ? ` · Business: ${check.metadata.business_name}` : ''}
                </p>
                <label htmlFor={`check-reason-${check.id}`} className="mt-3 block text-xs font-semibold text-slate-700">
                  Decision reason (required, audited)
                </label>
                <input id={`check-reason-${check.id}`} type="text" value={checkReason[check.id] || ''}
                  onChange={(e) => setCheckReason((p) => ({ ...p, [check.id]: e.target.value }))}
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/30" />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" disabled={checkBusy === check.id || !(checkReason[check.id] || '').trim()}
                    onClick={() => void decideCheck(check, 'approve')}
                    className="inline-flex min-h-[44px] items-center rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    Approve check
                  </button>
                  <button type="button" disabled={checkBusy === check.id || !(checkReason[check.id] || '').trim()}
                    onClick={() => void decideCheck(check, 'reject')}
                    className="inline-flex min-h-[44px] items-center rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    Reject check
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

export default AdminOrganizersPage;
