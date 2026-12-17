import React, { useState, useEffect } from 'react';
import { api, showToast } from '../../../lib/api';

// Keep in sync with LanguagePreference::SUPPORTED_LANGUAGES (backend).
const SUPPORTED_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'it', label: 'Italian' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ru', label: 'Russian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'he', label: 'Hebrew' },
  { code: 'ur', label: 'Urdu' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'tr', label: 'Turkish' },
  { code: 'pl', label: 'Polish' },
  { code: 'nl', label: 'Dutch' },
  { code: 'sv', label: 'Swedish' },
  { code: 'da', label: 'Danish' },
  { code: 'fi', label: 'Finnish' },
  { code: 'no', label: 'Norwegian' },
  { code: 'cs', label: 'Czech' },
  { code: 'el', label: 'Greek' },
  { code: 'th', label: 'Thai' },
  { code: 'vi', label: 'Vietnamese' },
  { code: 'id', label: 'Indonesian' },
  { code: 'ms', label: 'Malay' },
  { code: 'fil', label: 'Filipino' },
];

// RTL is derived from the language by the backend; mirror that here so the
// checkbox reflects what will actually be saved.
const RTL_LANGUAGES = new Set(['ar', 'he', 'ur']);

const LanguagePreferencePage = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [preferences, setPreferences] = useState({
    language: 'en',
    region: 'US',
    dateFormat: 'MM/DD/YYYY',
    timeFormat: '12-hour',
    currency: 'USD',
    numberFormat: 'period',
    rtlEnabled: false,
  });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .get('/users/me/language-preferences')
      .then((response) => {
        if (cancelled) return;
        const data = response.data ?? {};
        setPreferences({
          language: data.language ?? 'en',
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
          showToast('Unable to load language preferences', '', 'warning');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const updatePreference = (key, value) => {
    setPreferences((prev) => ({ ...prev, [key]: value }));
  };

  const save = async () => {
    setSaving(true);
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
      showToast('Language preferences saved', '', 'success');
    } catch {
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

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-slate-900">Language &amp; Region</h2>
          <p className="text-sm text-slate-500">Choose your preferred language and regional formats.</p>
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
        <div className="p-4 flex items-center justify-between">
          <div>
            <div className="font-semibold text-slate-900">Right-to-left layout</div>
            <div className="text-xs text-slate-500">
              Set automatically from your language (Arabic, Hebrew, Urdu).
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
