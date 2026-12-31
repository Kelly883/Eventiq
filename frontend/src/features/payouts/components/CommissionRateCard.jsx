import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminApi } from '../../admin/services/apiClient';

export const COMMISSION_SETTING_KEY = 'payments.platform_commission_percentage';
// Backend PlatformSettings::commissionPercentage() fallback when the
// setting row has not been seeded yet.
export const COMMISSION_DEFAULT_PERCENT = 10;

/**
 * Platform commission rate card for the admin Settlements page.
 * The rate itself lives in Admin Settings (payments category); this
 * card surfaces it where settlements are managed and edits the same
 * setting through the same API, so there is one source of truth.
 * Per-settlement commission amounts stay in each payout breakdown.
 */
const CommissionRateCard = () => {
  const [setting, setSetting] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await adminApi.listSettings({ category: 'payments', perPage: 50 });
        const rows = response?.data ?? [];
        const found = rows.find((s) => s.settingKey === COMMISSION_SETTING_KEY) ?? null;
        if (cancelled) return;
        setSetting(found);
        setDraft(found ? String(found.settingValue ?? '') : String(COMMISSION_DEFAULT_PERCENT));
      } catch {
        if (!cancelled) setLoadError('Could not load the commission rate. Open Admin Settings to check it.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const current = setting ? Number(setting.settingValue) : COMMISSION_DEFAULT_PERCENT;
  const value = Number(draft);
  const valid = draft.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 100;
  const unchanged = valid && value === current;
  const editable = Boolean(setting?.isEditable);

  const save = async () => {
    if (!valid || unchanged || !editable || saving) return;
    if (!window.confirm(
      `Change platform commission from ${current}% to ${value}%? `
      + 'It applies to settlements generated after the change; existing payouts keep their recorded rate.',
    )) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const updated = await adminApi.updateSetting(COMMISSION_SETTING_KEY, value);
      if (updated?.pendingApproval) {
        setNotice(`${updated.message} A second admin can approve it in Pending Approvals; the current rate is unchanged.`);
        setDraft(String(current));
        return;
      }
      if (updated?.settingKey) setSetting(updated);
      setNotice(`Platform commission updated to ${value}%.`);
    } catch (e) {
      setError(e?.response?.data?.message || 'Could not save the commission rate.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="commission-rate-heading" className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="commission-rate-heading" className="text-base font-semibold text-slate-900">
            Platform commission
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Deducted from organizer revenue when a settlement is generated, unless the
            organizer&apos;s settlement policy sets its own rate. Each payout&apos;s breakdown
            shows the commission actually charged.
          </p>
        </div>
        <Link
          to="/admin/settings?category=payments"
          className="min-h-[44px] inline-flex items-center justify-center shrink-0 text-sm font-semibold text-indigo-600 underline hover:text-indigo-700"
        >
          Admin Settings
        </Link>
      </div>

      {loading ? (
        <p role="status" className="mt-3 text-sm text-slate-500">Loading commission rate…</p>
      ) : loadError ? (
        <p role="alert" className="mt-3 text-sm text-red-700">{loadError}</p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div>
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Current rate</div>
              <div className="text-2xl font-bold text-slate-900">{current}%</div>
            </div>
            <div>
              <label htmlFor="commission-rate-input" className="block text-xs font-medium uppercase tracking-wide text-slate-500">
                New rate (%)
              </label>
              <input
                id="commission-rate-input"
                type="number"
                min="0"
                max="100"
                step="0.01"
                inputMode="decimal"
                value={draft}
                disabled={!editable || saving}
                onChange={(e) => { setDraft(e.target.value); setError(''); setNotice(''); }}
                aria-invalid={Boolean(draft.trim() && !valid)}
                aria-describedby="commission-rate-hint"
                className="mt-1 min-h-[44px] w-32 rounded-lg border border-slate-300 px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
              />
            </div>
            <button
              type="button"
              onClick={save}
              disabled={!editable || saving || !valid || unchanged}
              className="min-h-[44px] rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
            >
              {saving ? 'Saving…' : 'Save commission'}
            </button>
          </div>
          <p id="commission-rate-hint" className="mt-2 text-xs text-slate-400">
            Percentage between 0 and 100. Applies to newly generated settlements only.
          </p>
          {!setting && (
            <p role="status" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              The commission setting has not been seeded yet, so the platform default of{' '}
              {COMMISSION_DEFAULT_PERCENT}% is in effect. Seed admin settings (or run the
              Neon settings pack) to make it editable here.
            </p>
          )}
          {setting && !editable && (
            <p role="status" className="mt-2 text-sm text-amber-800">
              This rate is read-only for your admin role.
            </p>
          )}
          {draft.trim() && !valid && (
            <p role="alert" className="mt-2 text-sm text-red-700">Enter a percentage between 0 and 100.</p>
          )}
          {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
          {notice && <p role="status" className="mt-2 text-sm text-green-700">{notice}</p>}
        </>
      )}
    </section>
  );
};

export default CommissionRateCard;
