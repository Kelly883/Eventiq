import React, { useEffect } from 'react';
import { showToast, showToastWithAction } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import { useAccessibilityPreferencesStore } from '../../accessibility-localization/store/preferencesStores';
import ColorBlindnessSimulator from '../../accessibility-localization/components/ColorBlindnessSimulator';

const FONT_SIZE_OPTIONS = [12, 14, 16, 18, 20, 22, 24];
const LINE_HEIGHT_OPTIONS = [1.0, 1.15, 1.5, 1.75, 2.0];
const COLOR_BLINDNESS_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'protanopia', label: 'Protanopia (red-weak)' },
  { value: 'deuteranopia', label: 'Deuteranopia (green-weak)' },
  { value: 'tritanopia', label: 'Tritanopia (blue-weak)' },
];

const Toggle = ({ checked, onChange, disabled, id, label }) => (
  <button
    type="button"
    role="switch"
    id={id}
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-11 w-11 flex-shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 ${
      disabled ? 'opacity-50 cursor-not-allowed' : ''
    }`}
  >
    <span
      aria-hidden="true"
      className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
        checked ? 'bg-indigo-600' : 'bg-slate-400'
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[22px]' : 'translate-x-0.5'
        }`}
      />
    </span>
  </button>
);

const RangeField = ({ label, description, value, onChange, min, max, step, unit, id }) => (
  <div className="py-4">
    <div className="flex items-center justify-between">
      <div>
        <label htmlFor={id} className="text-sm font-semibold text-slate-900">
          {label}
        </label>
        {description && (
          <p className="text-xs text-slate-600 mt-0.5">{description}</p>
        )}
      </div>
      <span className="text-sm font-medium text-slate-600 tabular-nums min-w-[3rem] text-right">
        {value}{unit}
      </span>
    </div>
    <div className="mt-3">
      <input
        type="range"
        id={id}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        className="h-11 w-full cursor-pointer accent-indigo-600"
      />
    </div>
  </div>
);

const SelectField = ({ label, description, value, onChange, options, id }) => (
  <div className="py-4">
    <label htmlFor={id} className="text-sm font-semibold text-slate-900">
      {label}
    </label>
    {description && (
      <p className="text-xs text-slate-600 mt-0.5 mb-2">{description}</p>
    )}
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg min-h-[44px] border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  </div>
);

const AccessibilitySettingsPage = () => {
  // PRD 241: state lives in the accessibility store; edits are a live
  // PREVIEW only (not cached, reverted on leave without saving).
  const preferences = useAccessibilityPreferencesStore((state) => state.preferences);
  const storeLoading = useAccessibilityPreferencesStore((state) => state.isLoading);
  const saving = useAccessibilityPreferencesStore((state) => state.isSaving);
  const error = useAccessibilityPreferencesStore((state) => state.error);
  const loaded = useAccessibilityPreferencesStore((state) => state.loaded);
  const isDirty = useAccessibilityPreferencesStore((state) => state.isDirty);
  const loading = storeLoading || (!loaded && !error);
  const loadAccessibilityPreferences = useAccessibilityPreferencesStore(
    (state) => state.loadAccessibilityPreferences,
  );
  const updateAccessibilitySetting = useAccessibilityPreferencesStore(
    (state) => state.updateAccessibilitySetting,
  );
  const saveAccessibilityPreferences = useAccessibilityPreferencesStore(
    (state) => state.saveAccessibilityPreferences,
  );
  const resetStoreToDefaults = useAccessibilityPreferencesStore((state) => state.resetToDefaults);
  const discardChanges = useAccessibilityPreferencesStore((state) => state.discardChanges);
  const revertPreview = useAccessibilityPreferencesStore((state) => state.revertPreview);

  const load = () => {
    loadAccessibilityPreferences().catch(() => {
      showToast('Unable to load accessibility preferences', '', 'warning');
    });
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving without saving discards the preview.
  useEffect(() => revertPreview, [revertPreview]);

  // PRD 214: settings save automatically (debounced) to the real
  // preferences endpoint; the Save button remains as an explicit
  // retry. A failed auto-save leaves isDirty set and the error
  // banner offers Retry — never a silent loss.
  useEffect(() => {
    if (!isDirty || saving) return undefined;
    const timer = setTimeout(() => { void save(); }, 800);
    return () => clearTimeout(timer);
    // save is recreated each render; key on the dirty/saving state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDirty, saving, preferences]);

  const updatePreference = (key, value) => updateAccessibilitySetting(key, value);

  const resetToDefaults = () => {
    resetStoreToDefaults();
    showToast('Reset to defaults — saving automatically', '', 'info');
  };

  const save = async () => {
    try {
      await saveAccessibilityPreferences();
      showToast('Accessibility preferences saved', '', 'success');
    } catch {
      // PRD 323: a pending (unsaved) change gets a Retry action; a
      // validation revert just explains itself via the store error.
      const storeError = useAccessibilityPreferencesStore.getState().error;
      if (storeError && /pending/i.test(storeError)) {
        if (showToastWithAction) {
          showToastWithAction(
            'Failed to save setting',
            'Your changes are pending and not saved yet.',
            'warning',
            'Retry',
            () => { void save(); },
          );
        } else {
          showToast('Failed to save setting', 'Your changes are pending and not saved yet.', 'warning');
        }
      } else {
        showToast('Failed to save accessibility preferences', storeError || 'Your preview is not saved.', 'warning');
      }
    }
  };

  if (error && !loaded) {
    // Mirror the Language page: block the form entirely on load
    // failure instead of rendering defaults that Save would persist
    // over the user's real preferences.
    return (
      <div className="bg-white border border-red-200 rounded-2xl shadow-sm p-6" role="alert">
        <h2 className="text-2xl font-bold text-slate-900">Accessibility</h2>
        <p className="mt-2 text-sm text-red-700">{error}</p>
        <button
          type="button"
          onClick={load}
          className="mt-4 inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-900 hover:bg-slate-50"
        >
          Retry
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-6" role="status" aria-label="Loading accessibility preferences">
        <Skeleton variant="text" className="h-8 w-48" />
        <Skeleton variant="text" className="h-4 w-96 max-w-full" />
        <Skeleton variant="card" className="h-64" />
        <Skeleton variant="card" className="h-48" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <p className="text-sm text-slate-600">
            Customize how EventIQ looks and behaves to match your accessibility needs.
            Changes preview live and save automatically.
            {saving ? (
              <span role="status" className="ml-2 font-semibold text-slate-600">Saving…</span>
            ) : isDirty ? (
              <span role="status" className="ml-2 font-semibold text-amber-700">
                Unsaved changes
              </span>
            ) : loaded ? (
              <span role="status" className="ml-2 font-semibold text-emerald-700">Saved automatically</span>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={resetToDefaults}
            disabled={saving}
            className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm font-medium hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
          >
            Reset to defaults
          </button>
          {isDirty && (
            <button
              type="button"
              onClick={discardChanges}
              disabled={saving}
              className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm font-medium hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
            >
              Discard changes
            </button>
          )}
          <button
            type="button"
            onClick={save}
            disabled={saving || !isDirty}
            className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold shadow-sm hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving...' : 'Save preferences'}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700" role="alert">
          <span>{error}</span>
          {/pending/i.test(error) && (
            <button type="button" onClick={save} disabled={saving}
              className="inline-flex min-h-[44px] items-center rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50">
              Retry
            </button>
          )}
        </div>
      )}

      {/* Text */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900">Text</h2>
          <p className="text-xs text-slate-600 mt-1">
            Adjust text size and spacing for better readability.
          </p>
        </div>
        <div className="divide-y divide-slate-200">
          <div className="px-4 sm:px-6">
            <SelectField
              id="font-size"
              label="Font size"
              description="Adjust the base text size across the app."
              value={String(preferences.fontSize)}
              onChange={(value) => updatePreference('fontSize', parseInt(value, 10))}
              options={FONT_SIZE_OPTIONS.map((size) => ({ value: String(size), label: `${size}px` }))}
            />
          </div>
          <div className="px-4 sm:px-6">
            <SelectField
              id="line-height"
              label="Line height"
              description="Increase or decrease the space between lines of text."
              value={String(preferences.lineHeight)}
              onChange={(value) => updatePreference('lineHeight', parseFloat(value))}
              options={LINE_HEIGHT_OPTIONS.map((h) => ({ value: String(h), label: `${h}x` }))}
            />
          </div>
          <div className="px-4 sm:px-6">
            <RangeField
              id="letter-spacing"
              label="Letter spacing"
              description="Adjust the space between individual characters."
              value={preferences.letterSpacing}
              onChange={(value) => updatePreference('letterSpacing', value)}
              min={0}
              max={0.2}
              step={0.02}
              unit="em"
            />
          </div>
          <div className="px-4 sm:px-6">
            <RangeField
              id="word-spacing"
              label="Word spacing"
              description="Adjust the space between words."
              value={preferences.wordSpacing}
              onChange={(value) => updatePreference('wordSpacing', value)}
              min={0}
              max={0.2}
              step={0.02}
              unit="em"
            />
          </div>
        </div>
      </div>

      {/* Colors */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900">Colors</h2>
          <p className="text-xs text-slate-600 mt-1">
            Contrast and color perception settings.
          </p>
        </div>
        <div className="divide-y divide-slate-200">
          <div className="px-4 sm:px-6">
            <SelectField
              id="color-blindness-mode"
              label="Color blindness mode"
              description="Apply a color filter to help with color perception."
              value={preferences.colorBlindnessMode}
              onChange={(value) => updatePreference('colorBlindnessMode', value)}
              options={COLOR_BLINDNESS_OPTIONS}
            />
          </div>
          <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-4">
            <div>
              <label htmlFor="high-contrast" className="text-sm font-semibold text-slate-900">
                High contrast
              </label>
              <p className="text-xs text-slate-600 mt-0.5">Increase contrast for improved readability.</p>
            </div>
            <Toggle
              id="high-contrast"
              checked={preferences.highContrast}
              onChange={(value) => updatePreference('highContrast', value)}
              disabled={saving}
              label="High contrast"
            />
          </div>
        </div>
      </div>

      {/* Motion */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900">Motion</h2>
          <p className="text-xs text-slate-600 mt-1">
            Animation and transition preferences.
          </p>
        </div>
        <div className="divide-y divide-slate-200">
          <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-4">
            <div>
              <label htmlFor="reduced-motion" className="text-sm font-semibold text-slate-900">
                Reduced motion
              </label>
              <p className="text-xs text-slate-600 mt-0.5">Minimize animations and transitions.</p>
            </div>
            <Toggle
              id="reduced-motion"
              checked={preferences.motionReduced}
              onChange={(value) => updatePreference('motionReduced', value)}
              disabled={saving}
              label="Reduced motion"
            />
          </div>
        </div>
      </div>

      {/* Navigation */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900">Navigation</h2>
          <p className="text-xs text-slate-600 mt-1">
            Keyboard navigation and focus visibility.
          </p>
        </div>
        <div className="divide-y divide-slate-200">
          <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-4">
            <div>
              <label htmlFor="enhanced-focus" className="text-sm font-semibold text-slate-900">
                Enhanced focus indicator
              </label>
              <p className="text-xs text-slate-600 mt-0.5">Make keyboard focus easier to see.</p>
            </div>
            <Toggle
              id="enhanced-focus"
              checked={preferences.focusIndicatorEnhanced}
              onChange={(value) => updatePreference('focusIndicatorEnhanced', value)}
              disabled={saving}
              label="Enhanced focus indicator"
            />
          </div>
          <div className="px-4 sm:px-6 py-4">
      <details>
        <summary className="min-h-[44px] cursor-pointer text-base font-semibold text-slate-900">Keyboard shortcuts</summary>
        <ul className="mt-2 space-y-1 text-sm text-slate-600">
          <li><kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> — move between controls</li>
          <li><kbd>Enter</kbd> / <kbd>Space</kbd> — activate the focused button or switch</li>
          <li><kbd>Escape</kbd> — close dialogs and menus</li>
          <li><kbd>Arrow keys</kbd> — adjust sliders and move within lists</li>
        </ul>
      </details>
          </div>
        </div>
      </div>
      <section aria-label="Accessibility preview" className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-slate-900">Preview</h2>
          <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
            Sample content
          </span>
        </div>
        <ColorBlindnessSimulator mode={preferences.colorBlindnessMode}>
          <div
            data-testid="accessibility-preview-body"
            className={preferences.motionReduced ? 'transition-none' : 'transition-all'}
            style={{
              fontSize: `${preferences.fontSize}px`,
              lineHeight: preferences.lineHeight,
              letterSpacing: `${preferences.letterSpacing}em`,
              wordSpacing: `${preferences.wordSpacing}em`,
              backgroundColor: preferences.highContrast ? '#000000' : '#ffffff',
              color: preferences.highContrast ? '#ffffff' : '#1e293b',
              padding: '1rem',
              borderRadius: '0.5rem',
              marginTop: '0.75rem',
            }}
          >
            <p style={{ fontWeight: 700, fontSize: '1.25em' }}>Sample heading: events near you</p>
            <p>
              Sample text: this paragraph shows how body text reads with your current
              settings applied. Ticket updates and event reminders will look like this.
            </p>
            <ul style={{ listStyle: 'disc', paddingLeft: '1.25em' }}>
              <li>Sample list item one</li>
              <li>Sample list item two</li>
            </ul>
            <div aria-hidden="true" style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              {['#dc2626', '#16a34a', '#2563eb', '#eab308'].map((c) => (
                <span key={c} style={{ width: 24, height: 24, borderRadius: 4, backgroundColor: c, display: 'inline-block' }} />
              ))}
            </div>
          </div>
        </ColorBlindnessSimulator>
      </section>
    </div>
  );
};

export default AccessibilitySettingsPage;
