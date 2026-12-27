import React from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import AdminEmailTemplateManagementPage from '../../email-notifications/pages/AdminEmailTemplateManagementPage';
import AdminPushTemplateManagementPage from '../../push-notifications/components/AdminPushTemplateManagementPage';
import { adminApi } from '../services/apiClient';
import { useUrlListState } from '../hooks/useUrlListState';
import { PaginationControls } from '../components/common/PaginationControls';
import { ConfirmDialog } from '../components/common/ConfirmDialog';
import { validateSetting, validateFraudThresholdPair, settingHint } from '../utils/settingValidation';
import { normalizePagination } from '../utils/pagination';
import { adminErrorMessage, adminErrorStatus, reportAdminError } from '../utils/adminErrors';
import { AdminAccessDenied } from '../components/common/AdminAccessDenied';
import { AdminPageHeader } from '../components/common/AdminPageHeader';

const CATEGORIES = ['platform', 'fraud', 'payments', 'notifications', 'system'];

const draftOf = (setting) =>
  setting.valueType === 'json'
    ? JSON.stringify(setting.settingValue ?? {}, null, 2)
    : String(setting.settingValue ?? '');

const SettingRow = ({ setting, allSettings, onSaved }) => {
  const [draft, setDraft] = React.useState(() => draftOf(setting));
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [saved, setSaved] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [pendingNotice, setPendingNotice] = React.useState('');

  React.useEffect(() => {
    setDraft(draftOf(setting));
  }, [setting]);

  const validation = validateSetting(setting, draft);
  const pairError = validation.error
    ? undefined
    : validateFraudThresholdPair(setting, validation.value, allSettings ?? []);
  const fieldError = error || validation.error || pairError;
  const hint = settingHint(setting);
  const unchanged = draft === draftOf(setting);
  const isMaintenance = setting.settingKey === 'platform.maintenance_mode';
  const enablingMaintenance = isMaintenance && validation.value === true && setting.settingValue !== true;

  const save = async () => {
    if (fieldError) return;
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const updated = await adminApi.updateSetting(setting.settingKey, validation.value);
      setConfirming(false);
      if (updated?.pendingApproval) {
        setPendingNotice(
          `${updated.message} A second admin can approve it in Pending Approvals; the current value is unchanged.`,
        );
        setDraft(draftOf(setting));
        return;
      }
      setSaved(true);
      onSaved?.(updated);
    } catch (e) {
      reportAdminError(e, 'settings-save');
      setError(adminErrorMessage(e, 'Could not save setting.'));
    } finally {
      setSaving(false);
    }
  };

  const fieldId = `setting-${setting.settingKey.replace(/[^a-z0-9]+/gi, '-')}`;
  const describedBy = [hint && `${fieldId}-hint`, fieldError && `${fieldId}-error`]
    .filter(Boolean)
    .join(' ') || undefined;

  return (
    <div className="py-4 border-b border-slate-100">
      <div className="flex flex-wrap items-baseline gap-2">
        <code className="min-w-0 font-semibold text-slate-900 [overflow-wrap:anywhere]">{setting.settingKey}</code>
        <span className="text-xs text-slate-500">
          {setting.category} · {setting.valueType}
          {!setting.isEditable && ' · read-only'}
        </span>
        {isMaintenance && setting.settingValue === true && (
          <span className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded px-2 py-0.5">
            Maintenance mode is ON — non-admin traffic is blocked
          </span>
        )}
      </div>
      {setting.description && <p className="mt-1 text-sm text-slate-500">{setting.description}</p>}
      <div className="mt-2 flex gap-2 items-start">
        {setting.valueType === 'boolean' ? (
          <select
            id={fieldId}
            className="min-w-0 max-w-full border rounded px-3 py-2 text-sm"
            value={draft}
            disabled={!setting.isEditable || saving}
            onChange={(e) => { setDraft(e.target.value); setSaved(false); }}
            aria-label={setting.settingKey}
            aria-describedby={describedBy}
          >
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        ) : setting.valueType === 'json' ? (
          <textarea
            id={fieldId}
            className="min-w-0 flex-1 border rounded px-3 py-2 text-sm font-mono"
            rows={3}
            value={draft}
            disabled={!setting.isEditable || saving}
            onChange={(e) => { setDraft(e.target.value); setSaved(false); }}
            aria-label={setting.settingKey}
            aria-invalid={Boolean(fieldError)}
            aria-describedby={describedBy}
          />
        ) : (
          <input
            id={fieldId}
            className="min-w-0 flex-1 border rounded px-3 py-2 text-sm"
            type={setting.valueType === 'number' ? 'number' : 'text'}
            value={draft}
            disabled={!setting.isEditable || saving}
            onChange={(e) => { setDraft(e.target.value); setSaved(false); }}
            aria-label={setting.settingKey}
            aria-invalid={Boolean(fieldError)}
            aria-describedby={describedBy}
          />
        )}
        <button
          type="button"
          disabled={!setting.isEditable || saving || unchanged || Boolean(fieldError)}
          onClick={() => setConfirming(true)}
          className="px-3 py-2 rounded bg-slate-900 text-white text-sm disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {hint && <p id={`${fieldId}-hint`} className="mt-1 text-xs text-slate-400">{hint}</p>}
      {enablingMaintenance && (
        <p className="mt-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2" role="alert">
          Warning: turning maintenance mode on blocks all non-admin traffic (organizers, attendees and
          ticket sales) until it is turned off again.
        </p>
      )}
      {setting.lastModifiedByName && (
        <p className="mt-1 text-xs text-slate-400">
          Last modified by {setting.lastModifiedByName}
          {setting.lastModifiedAt ? ` on ${new Date(setting.lastModifiedAt).toLocaleString()}` : ''}
        </p>
      )}
      {fieldError && !unchanged && (
        <p id={`${fieldId}-error`} className="mt-1 text-sm text-red-700" role="alert">{fieldError}</p>
      )}
      {saved && <p className="mt-1 text-sm text-green-700" role="status">Saved.</p>}
      {pendingNotice && (
        <p className="mt-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2" role="status">
          {pendingNotice}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        title={enablingMaintenance ? 'Turn maintenance mode ON?' : `Update ${setting.settingKey}?`}
        description={
          enablingMaintenance
            ? 'All non-admin traffic will be blocked immediately — organizers and attendees cannot use the platform and ticket sales stop — until an admin turns maintenance mode off. Admins keep access.'
            : `Change ${setting.settingKey} from ${JSON.stringify(setting.settingValue)} to ${JSON.stringify(validation.value)}? This takes effect immediately and is recorded in the audit log.`
        }
        confirmLabel={enablingMaintenance ? 'Turn on maintenance mode' : 'Save setting'}
        destructive={enablingMaintenance}
        reasonLabel={null}
        busy={saving}
        error={error}
        onConfirm={save}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
};

const PlatformSettings = () => {
  const { values, setValues, setPage, setPerPage } = useUrlListState({
    page: 1,
    perPage: 20,
    category: '',
  });
  const [settings, setSettings] = React.useState([]);
  const [pagination, setPagination] = React.useState({ total: 0, perPage: 20, currentPage: 1, lastPage: 1 });
  const [loading, setLoading] = React.useState(true);
  const [isRefetching, setIsRefetching] = React.useState(false);
  const [error, setError] = React.useState('');
  const [errorStatus, setErrorStatus] = React.useState(null);
  const hasDataRef = React.useRef(false);
  const { page, perPage, category } = values;

  const load = React.useCallback(async () => {
    if (hasDataRef.current) setIsRefetching(true);
    else setLoading(true);
    setError('');
    try {
      const response = await adminApi.listSettings({
        category: category || undefined,
        page,
        perPage,
      });
      setSettings(response.data ?? []);
      setPagination(normalizePagination(response, { page, perPage }));
      hasDataRef.current = true;
    } catch (e) {
      reportAdminError(e, 'settings');
      setErrorStatus(adminErrorStatus(e));
      setError(adminErrorMessage(e, 'Failed to load settings.'));
    } finally {
      setLoading(false);
      setIsRefetching(false);
    }
  }, [category, page, perPage]);

  React.useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="mt-10 bg-white rounded-xl border border-slate-200 p-6 shadow-sm" aria-labelledby="platform-settings-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="platform-settings-heading" className="text-lg font-semibold text-slate-800">
          Platform settings
        </h2>
        <select
          className="border rounded px-3 py-2 text-sm"
          value={category}
          onChange={(e) => setValues({ category: e.target.value })}
          aria-label="Setting category"
        >
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </div>
      {loading && <div className="animate-pulse h-32 bg-gray-100 rounded mt-4" aria-busy="true" />}
      {errorStatus === 403
        ? <div className="mt-4"><AdminAccessDenied pageName="platform settings" /></div>
        : error && <p className="mt-4 text-sm text-red-700" role="alert">{error}</p>}
      {!loading && !error && settings.length === 0 && (
        <p className="mt-4 text-sm text-slate-500">
          No settings found. Seed defaults with{' '}
          <code>php artisan db:seed --class=AdminSettingsSeeder</code>.
        </p>
      )}
      {!loading &&
        settings.map((setting) => (
          <SettingRow
            key={setting.id}
            setting={setting}
            allSettings={settings}
            onSaved={(updated) =>
              setSettings((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
            }
          />
        ))}
      <PaginationControls
        page={pagination.currentPage}
        lastPage={pagination.lastPage}
        perPage={pagination.perPage}
        total={pagination.total}
        disabled={isRefetching}
        onPageChange={setPage}
        onPerPageChange={setPerPage}
        label="Settings pagination"
      />
    </section>
  );
};

const AdminSettingsLandingPage = () => {
  const settingsCards = [
    {
      to: '/admin/settings/email-templates',
      icon: '✉️',
      title: 'Email Templates',
      description: 'Transactional notification templates for emails sent to users.',
    },
    {
      to: '/admin/settings/push-templates',
      icon: '📱',
      title: 'Push Templates',
      description: 'Mobile and web push notification templates.',
    },
  ];

  return (
    <div className="max-w-3xl mx-auto">
      <AdminPageHeader icon="⚙️" title="Settings" subtitle="Manage platform configuration and notification templates." />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
        {settingsCards.map((card) => (
          <Link
            key={card.to}
            to={card.to}
            className="block rounded-3xl border border-slate-200 bg-white p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md"
          >
            <div aria-hidden="true" className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-rose-500 text-xl text-white shadow-md shadow-indigo-200">{card.icon}</div>
            <h2 className="text-lg font-semibold text-slate-800">{card.title}</h2>
            <p className="text-sm text-slate-500 mt-1">{card.description}</p>
          </Link>
        ))}
      </div>

      <PlatformSettings />
    </div>
  );
};

const AdminSettingsNotFoundPage = () => (
  <div className="max-w-3xl mx-auto rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
    <h1 className="text-2xl font-extrabold text-slate-900">Settings page not found</h1>
    <p className="mt-2 text-sm text-slate-500">
      That admin settings section does not exist.
    </p>
    <Link
      to="/admin/settings"
      className="mt-6 inline-block rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
    >
      Back to Settings
    </Link>
  </div>
);

const AdminSettingsPage = () => (
  <Routes>
    <Route index element={<AdminSettingsLandingPage />} />
    <Route path="email-templates/*" element={<AdminEmailTemplateManagementPage />} />
    <Route path="push-templates/*" element={<AdminPushTemplateManagementPage />} />
    <Route path="*" element={<AdminSettingsNotFoundPage />} />
  </Routes>
);

export default AdminSettingsPage;
