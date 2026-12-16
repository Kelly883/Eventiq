import React from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import AdminEmailTemplateManagementPage from '../../email-notifications/pages/AdminEmailTemplateManagementPage';
import AdminPushTemplateManagementPage from '../../push-notifications/components/AdminPushTemplateManagementPage';
import { adminApi } from '../services/apiClient';

const CATEGORIES = ['platform', 'fraud', 'payments', 'notifications', 'system'];

const SettingRow = ({ setting, onSaved }) => {
  const [draft, setDraft] = React.useState(() =>
    setting.valueType === 'json'
      ? JSON.stringify(setting.settingValue ?? {}, null, 2)
      : String(setting.settingValue ?? '')
  );
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [saved, setSaved] = React.useState(false);

  React.useEffect(() => {
    setDraft(
      setting.valueType === 'json'
        ? JSON.stringify(setting.settingValue ?? {}, null, 2)
        : String(setting.settingValue ?? '')
    );
  }, [setting]);

  const save = async () => {
    setError('');
    setSaved(false);
    let value;
    try {
      if (setting.valueType === 'boolean') value = draft === 'true';
      else if (setting.valueType === 'number') {
        value = Number(draft);
        if (Number.isNaN(value)) throw new Error('Value must be a number.');
      } else if (setting.valueType === 'json') value = JSON.parse(draft);
      else value = draft;
    } catch (e) {
      setError(e.message || 'Invalid value.');
      return;
    }
    if (!window.confirm(`Update ${setting.settingKey}?`)) return;
    setSaving(true);
    try {
      const updated = await adminApi.updateSetting(setting.settingKey, value);
      setSaved(true);
      onSaved?.(updated);
    } catch (e) {
      setError(e?.response?.data?.message || e?.message || 'Could not save setting.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="py-4 border-b border-slate-100">
      <div className="flex flex-wrap items-baseline gap-2">
        <code className="font-semibold text-slate-900">{setting.settingKey}</code>
        <span className="text-xs text-slate-500">
          {setting.category} · {setting.valueType}
          {!setting.isEditable && ' · read-only'}
        </span>
      </div>
      {setting.description && <p className="mt-1 text-sm text-slate-500">{setting.description}</p>}
      <div className="mt-2 flex gap-2 items-start">
        {setting.valueType === 'boolean' ? (
          <select
            className="border rounded px-3 py-2 text-sm"
            value={draft}
            disabled={!setting.isEditable || saving}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={setting.settingKey}
          >
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        ) : setting.valueType === 'json' ? (
          <textarea
            className="flex-1 border rounded px-3 py-2 text-sm font-mono"
            rows={3}
            value={draft}
            disabled={!setting.isEditable || saving}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={setting.settingKey}
          />
        ) : (
          <input
            className="flex-1 border rounded px-3 py-2 text-sm"
            type={setting.valueType === 'number' ? 'number' : 'text'}
            value={draft}
            disabled={!setting.isEditable || saving}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={setting.settingKey}
          />
        )}
        <button
          type="button"
          disabled={!setting.isEditable || saving}
          onClick={save}
          className="px-3 py-2 rounded bg-slate-900 text-white text-sm disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {setting.lastModifiedByName && (
        <p className="mt-1 text-xs text-slate-400">
          Last modified by {setting.lastModifiedByName}
          {setting.lastModifiedAt ? ` on ${new Date(setting.lastModifiedAt).toLocaleString()}` : ''}
        </p>
      )}
      {error && <p className="mt-1 text-sm text-red-700" role="alert">{error}</p>}
      {saved && <p className="mt-1 text-sm text-green-700" role="status">Saved.</p>}
    </div>
  );
};

const PlatformSettings = () => {
  const [settings, setSettings] = React.useState([]);
  const [category, setCategory] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await adminApi.listSettings({ category: category || undefined, perPage: 100 });
      setSettings(response.data);
    } catch (e) {
      setError(e?.response?.data?.message || e?.message || 'Failed to load settings.');
    } finally {
      setLoading(false);
    }
  }, [category]);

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
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Setting category"
        >
          <option value="">All categories</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </div>
      {loading && <div className="animate-pulse h-32 bg-gray-100 rounded mt-4" />}
      {error && <p className="mt-4 text-sm text-red-700" role="alert">{error}</p>}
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
            onSaved={(updated) =>
              setSettings((prev) => prev.map((s) => (s.id === updated.id ? updated : s)))
            }
          />
        ))}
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
      <div className="mb-8">
        <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">Settings</h1>
        <p className="mt-2 text-sm text-slate-500">
          Manage platform configuration and notification templates.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
        {settingsCards.map((card) => (
          <Link
            key={card.to}
            to={card.to}
            className="block bg-white rounded-xl border border-slate-200 p-6 shadow-sm hover:border-indigo-300 hover:shadow-md transition-all"
          >
            <div className="text-3xl mb-3">{card.icon}</div>
            <h2 className="text-lg font-semibold text-slate-800">{card.title}</h2>
            <p className="text-sm text-slate-500 mt-1">{card.description}</p>
          </Link>
        ))}
      </div>

      <PlatformSettings />
    </div>
  );
};

const AdminSettingsPage = () => (
  <Routes>
    <Route index element={<AdminSettingsLandingPage />} />
    <Route path="email-templates/*" element={<AdminEmailTemplateManagementPage />} />
    <Route path="push-templates/*" element={<AdminPushTemplateManagementPage />} />
  </Routes>
);

export default AdminSettingsPage;
