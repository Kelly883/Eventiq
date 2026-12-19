import React, { useState, useEffect } from 'react';
import { api, showToast } from '../../../lib/api';
import { applyLanguagePreference, cacheDateTimeFormats } from '../../../lib/userPreferences';

// Only languages with a bundled translation file are offered — offering
// the full backend list implied translations that do not exist (choosing
// one silently fell back to English). Keep in sync with
// features/accessibility-localization/i18n/config.ts BUNDLED_LANGUAGES.
const SUPPORTED_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ar', label: 'Arabic' },
];

// RTL is derived from the language by the backend; mirror that here so the
// checkbox reflects what will actually be saved.
const RTL_LANGUAGES = new Set(['ar']);

const LanguagePreferencePage = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [saveError, setSaveError] = useState(null);
  const [saved, setSaved] = useState(false);
  const [preferences, setPreferences] = useState({
    language: 'en',
    region: 'US',
    dateFormat: 'MM/DD/YYYY',
    timeFormat: '12-hour',
    currency: 'USD',
    numberFormat: 'period',
    rtlEnabled: false,
  });

  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api
      .get('/users/me/language-preferences')
      .then((response) => {
        if (cancelled) return;
        const data = response.data ?? {};
        setPreferences({
          // A previously-saved language without a bundle displays as en.
          language: SUPPORTED_LANGUAGES.some((l) => l.code === data.language) ? data.language : 'en',
          region: data.region ?? 'US',
          dateFormat: data.dateFormat ?? 'MM/DD/YYYY',
          timeFormat: data.timeFormat ?? '12-hour',
          currency: data.currency ?? 'USD',
          numberFormat: data.numberFormat ?? 'period',
          rtlEnabled: data.rtlEnabled ?? false,
        });
      })
      .catch(() => {
        if (!cancelled) {
          // Do not present defaults as if they were the saved values.
          setLoadError('Unable to load your saved language preferences.');
          showToast('Unable to load language preferences', '', 'warning');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const updatePreference = (key, value) => {
    setSaved(false);
    setPreferences((prev) => ({ ...prev, [key]: value }));
  };

  const save = async () => {
    setSaving(true);
    setSaveError(null);
    setSaved(false);
    try {
      await api.patch('/users/me/language-preferences/update', {
        language: preferences.language,
        region: preferences.region,
        dateFormat: preferences.dateFormat,
        timeFormat: preferences.timeFormat,
        currency: preferences.currency,
        numberFormat: preferences.numberFormat,
        rtlEnabled: RTL_LANGUAGES.has(preferences.language),
      });
      // Apply immediately (i18next + <html lang/dir> + Intl locale),
      // not just on next boot.
      await applyLanguagePreference(preferences.language, preferences.region);
      // Date/time patterns are applied to dashboard and ticket dates.
      cacheDateTimeFormats(preferences.dateFormat, preferences.timeFormat);
      setSaved(true);
      showToast('Language preferences saved', '', 'success');
    } catch {
      setSaveError('Failed to save language preferences. Your changes were not saved.');
      showToast('Failed to save language preferences', '', 'warning');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[40vh]">
        <p className="text-sm text-slate-500">Loading language preferences...</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="bg-white border border-red-200 rounded-xl shadow-sm p-6" role="alert">
        <h2 className="text-2xl font-bold text-slate-900">Language &amp; region</h2>
        <p className="mt-2 text-sm text-red-700">{loadError}</p>
        <button
          type="button"
          onClick={() => setReloadKey((k) => k + 1)}
          className="mt-4 px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Language &amp; Region</h2>
          <p className="text-sm text-slate-500">Choose your preferred language and regional formats. Translation coverage is partial: only core navigation, dashboard, and settings headings are translated for the languages listed — most other screens remain in English for now. Your date and time formats apply to dashboard and ticket dates.</p>
          {saved && <p role="status" className="mt-1 text-sm text-emerald-700">Preferences saved.</p>}
          {saveError && <p role="alert" className="mt-1 text-sm text-red-700">{saveError}</p>}
        </div>
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save preferences'}
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl shadow-sm divide-y divide-slate-100">
        <div className="p-4">
          <div className="font-semibold text-slate-900">Language</div>
          <div className="mt-2">
            <select
              value={preferences.language}
              onChange={(event) => updatePreference('language', event.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            >
              {SUPPORTED_LANGUAGES.map((language) => (
                <option key={language.code} value={language.code}>
                  {language.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="p-4">
          <div className="font-semibold text-slate-900">Date format</div>
          <div className="mt-2">
            <select
              value={preferences.dateFormat}
              onChange={(event) => updatePreference('dateFormat', event.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            >
              <option value="MM/DD/YYYY">MM/DD/YYYY</option>
              <option value="DD/MM/YYYY">DD/MM/YYYY</option>
              <option value="YYYY-MM-DD">YYYY-MM-DD</option>
            </select>
          </div>
        </div>
        <div className="p-4">
          <div className="font-semibold text-slate-900">Time format</div>
          <div className="mt-2">
            <select
              value={preferences.timeFormat}
              onChange={(event) => updatePreference('timeFormat', event.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              aria-label="Time format"
            >
              <option value="12-hour">12-hour (2:30 PM)</option>
              <option value="24-hour">24-hour (14:30)</option>
            </select>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Preview:{' '}
            {(() => {
              const now = new Date();
              const dd = String(now.getDate()).padStart(2, '0');
              const mm = String(now.getMonth() + 1).padStart(2, '0');
              const yyyy = now.getFullYear();
              const date =
                preferences.dateFormat === 'DD/MM/YYYY'
                  ? `${dd}/${mm}/${yyyy}`
                  : preferences.dateFormat === 'YYYY-MM-DD'
                    ? `${yyyy}-${mm}-${dd}`
                    : `${mm}/${dd}/${yyyy}`;
              const time = now.toLocaleTimeString(undefined, {
                hour: 'numeric',
                minute: '2-digit',
                hour12: preferences.timeFormat !== '24-hour',
              });
              return `${date}, ${time}`;
            })()}
          </p>
        </div>
        <div className="p-4 flex items-center justify-between">
          <div>
            <div className="font-semibold text-slate-900">Right-to-left layout</div>
            <div className="text-xs text-slate-500">
              Set automatically from your language (Arabic).
            </div>
          </div>
          <input
            type="checkbox"
            checked={RTL_LANGUAGES.has(preferences.language)}
            disabled
            readOnly
            aria-label="Right-to-left layout (automatic)"
          />
        </div>
      </div>
    </div>
  );
};

export default LanguagePreferencePage;
