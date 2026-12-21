import React, { useEffect } from 'react';
import { showToast, showToastWithAction } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import { useAccessibilityPreferencesStore } from '../../accessibility-localization/store/preferencesStores';
import AccessibilityPreview from '../../accessibility-localization/components/AccessibilityPreview';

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
    className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none focus:ring-2 focus:ring-[#FF6B6B] focus:ring-offset-2 ${
      checked ? 'bg-[#FF6B6B]' : 'bg-[#E3E4E6]'
    } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
  >
    <span
      className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-5' : 'translate-x-0'
      }`}
    />
  </button>
);

const RangeField = ({ label, description, value, onChange, min, max, step, unit, id }) => (
  <div className="py-4">
    <div className="flex items-center justify-between">
      <div>
        <label htmlFor={id} className="text-sm font-semibold text-[#333333]">
          {label}
        </label>
        {description && (
          <p className="text-xs text-[#999999] mt-0.5">{description}</p>
        )}
      </div>
      <span className="text-sm font-medium text-[#666666] tabular-nums min-w-[3rem] text-right">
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
        className="w-full h-2 bg-[#E3E4E6] rounded-full appearance-none cursor-pointer accent-[#FF6B6B]"
      />
    </div>
  </div>
);

const SelectField = ({ label, description, value, onChange, options, id }) => (
  <div className="py-4">
    <label htmlFor={id} className="text-sm font-semibold text-[#333333]">
      {label}
    </label>
    {description && (
      <p className="text-xs text-[#999999] mt-0.5 mb-2">{description}</p>
    )}
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg border border-[#E3E4E6] bg-white px-3 py-2 text-sm text-[#333333] focus:outline-none focus:ring-2 focus:ring-[#FF6B6B] focus:border-[#FF6B6B]"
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
      <div className="bg-white border border-red-200 rounded-xl shadow-sm p-6" role="alert">
        <h2 className="text-2xl font-bold text-[#333333]">Accessibility</h2>
        <p className="mt-2 text-sm text-[#dc2626]">{error}</p>
        <button
          type="button"
          onClick={load}
          className="mt-4 px-4 py-2 rounded-lg border border-[#E3E4E6] bg-white text-sm font-semibold text-[#333333] hover:bg-[#F7F8FA]"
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
          <h2 className="text-2xl font-bold text-[#333333]">Accessibility</h2>
          <p className="text-sm text-[#666666] mt-1">
            Customize how Eventiq looks and behaves to match your accessibility needs.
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
            className="px-4 py-2 rounded-lg border border-[#E3E4E6] bg-white text-[#333333] text-sm font-medium hover:bg-[#F7F8FA] disabled:opacity-50 transition-colors"
          >
            Reset to defaults
          </button>
          {isDirty && (
            <button
              type="button"
              onClick={discardChanges}
              disabled={saving}
              className="px-4 py-2 rounded-lg border border-[#E3E4E6] bg-white text-[#333333] text-sm font-medium hover:bg-[#F7F8FA] disabled:opacity-50 transition-colors"
            >
              Discard changes
            </button>
          )}
          <button
            type="button"
            onClick={save}
            disabled={saving || !isDirty}
            className="px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545] disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving...' : 'Save preferences'}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-[#fef2f2] border border-[#fecaca] rounded-lg text-sm text-[#dc2626]" role="alert">
          <span>{error}</span>
          {/pending/i.test(error) && (
            <button type="button" onClick={save} disabled={saving}
              className="rounded-lg bg-[#dc2626] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#b91c1c] disabled:opacity-50">
              Retry
            </button>
          )}
        </div>
      )}

      {/* Text */}
      <div className="bg-white border border-[#E3E4E6] rounded-xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h3 className="text-base font-semibold text-[#333333]">Text</h3>
          <p className="text-xs text-[#999999] mt-1">
            Adjust text size and spacing for better readability.
          </p>
        </div>
        <div className="divide-y divide-[#E3E4E6]">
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
      <div className="bg-white border border-[#E3E4E6] rounded-xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h3 className="text-base font-semibold text-[#333333]">Colors</h3>
          <p className="text-xs text-[#999999] mt-1">
            Contrast and color perception settings.
          </p>
        </div>
        <div className="divide-y divide-[#E3E4E6]">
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
              <label htmlFor="high-contrast" className="text-sm font-semibold text-[#333333]">
                High contrast
              </label>
              <p className="text-xs text-[#999999] mt-0.5">Increase contrast for improved readability.</p>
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
      <div className="bg-white border border-[#E3E4E6] rounded-xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h3 className="text-base font-semibold text-[#333333]">Motion</h3>
          <p className="text-xs text-[#999999] mt-1">
            Animation and transition preferences.
          </p>
        </div>
        <div className="divide-y divide-[#E3E4E6]">
          <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-4">
            <div>
              <label htmlFor="reduced-motion" className="text-sm font-semibold text-[#333333]">
                Reduced motion
              </label>
              <p className="text-xs text-[#999999] mt-0.5">Minimize animations and transitions.</p>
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
      <div className="bg-white border border-[#E3E4E6] rounded-xl shadow-sm">
        <div className="p-4 sm:p-6">
          <h3 className="text-base font-semibold text-[#333333]">Navigation</h3>
          <p className="text-xs text-[#999999] mt-1">
            Keyboard navigation and focus visibility.
          </p>
        </div>
        <div className="divide-y divide-[#E3E4E6]">
          <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-4">
            <div>
              <label htmlFor="enhanced-focus" className="text-sm font-semibold text-[#333333]">
                Enhanced focus indicator
              </label>
              <p className="text-xs text-[#999999] mt-0.5">Make keyboard focus easier to see.</p>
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
        <summary className="min-h-[44px] cursor-pointer text-base font-semibold text-[#333333]">Keyboard shortcuts</summary>
        <ul className="mt-2 space-y-1 text-sm text-[#666666]">
          <li><kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> — move between controls</li>
          <li><kbd>Enter</kbd> / <kbd>Space</kbd> — activate the focused button or switch</li>
          <li><kbd>Escape</kbd> — close dialogs and menus</li>
          <li><kbd>Arrow keys</kbd> — adjust sliders and move within lists</li>
        </ul>
      </details>
          </div>
        </div>
      </div>
      <AccessibilityPreview {...preferences} />
    </div>
  );
};

export default AccessibilitySettingsPage;
