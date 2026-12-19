import { describe, it, expect, beforeEach } from 'vitest';
import {
  applyAccessibilityPreferences,
  applyCachedAccessibilityPreferences,
  cacheDateTimeFormats,
  clearUserPreferencesCache,
  formatUserDate,
  normalizeAccessibilityPreferences,
} from '../userPreferences';

describe('applyAccessibilityPreferences', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
    delete document.documentElement.dataset.highContrast;
    delete document.documentElement.dataset.reducedMotion;
  });

  it('applies font size, CSS vars and data attributes app-wide', () => {
    applyAccessibilityPreferences({
      fontSize: 20, highContrast: true, motionReduced: true,
      lineHeight: 1.75, letterSpacing: 0.1, wordSpacing: 0.05,
      focusIndicatorEnhanced: true, colorBlindnessMode: 'deuteranopia',
    });
    const root = document.documentElement;
    expect(root.style.fontSize).toBe('20px');
    expect(root.style.getPropertyValue('--a11y-font-size')).toBe('20px');
    expect(root.style.getPropertyValue('--a11y-line-height')).toBe('1.75');
    expect(root.dataset.highContrast).toBe('true');
    expect(root.dataset.reducedMotion).toBe('true');
    expect(root.dataset.focusEnhanced).toBe('true');
    expect(root.dataset.colorBlindness).toBe('deuteranopia');
    expect(root.classList.contains('a11y-high-contrast')).toBe(true);
  });

  it('caches prefs and reapplies them at boot', () => {
    applyAccessibilityPreferences({ fontSize: 18, highContrast: true });
    document.documentElement.style.fontSize = '';
    applyCachedAccessibilityPreferences();
    expect(document.documentElement.style.fontSize).toBe('18px');
    expect(document.documentElement.dataset.highContrast).toBe('true');
  });

  it('clamps out-of-range values', () => {
    const prefs = normalizeAccessibilityPreferences({ fontSize: 99, lineHeight: 9 });
    expect(prefs.fontSize).toBe(24);
    expect(prefs.lineHeight).toBe(2);
  });
});

describe('preview applies and logout clearing', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('style');
  });

  it('preview apply (cache: false) does not write the boot cache', () => {
    applyAccessibilityPreferences({ fontSize: 22 }, { cache: false });
    expect(document.documentElement.style.fontSize).toBe('22px');
    expect(localStorage.getItem('eventiq-accessibility-preferences')).toBeNull();
  });

  it('clearUserPreferencesCache drops caches and resets the document', () => {
    applyAccessibilityPreferences({ fontSize: 22, highContrast: true });
    cacheDateTimeFormats('DD/MM/YYYY', '24-hour');
    localStorage.setItem('language', 'fr');
    localStorage.setItem('eventiq-locale', 'fr-FR');
    document.documentElement.lang = 'fr';
    document.documentElement.dir = 'rtl';

    clearUserPreferencesCache();

    expect(localStorage.getItem('eventiq-accessibility-preferences')).toBeNull();
    expect(localStorage.getItem('language')).toBeNull();
    expect(localStorage.getItem('eventiq-locale')).toBeNull();
    expect(localStorage.getItem('eventiq-date-format')).toBeNull();
    expect(document.documentElement.style.fontSize).toBe('');
    expect(document.documentElement.dataset.highContrast).toBeUndefined();
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
  });
});

describe('formatUserDate', () => {
  beforeEach(() => localStorage.clear());

  it('applies the saved date pattern', () => {
    const date = new Date(2027, 0, 5, 14, 30);
    cacheDateTimeFormats('DD/MM/YYYY', '24-hour');
    expect(formatUserDate(date)).toBe('05/01/2027');
    expect(formatUserDate(date, { withTime: true })).toContain('14:30');
    cacheDateTimeFormats('MM/DD/YYYY', '12-hour');
    expect(formatUserDate(date)).toBe('01/05/2027');
    cacheDateTimeFormats('YYYY-MM-DD', '24-hour');
    expect(formatUserDate(date)).toBe('2027-01-05');
  });

  it('handles missing and invalid values', () => {
    expect(formatUserDate(null)).toBe('—');
    expect(formatUserDate('not-a-date')).toBe('—');
  });
});
