import { describe, it, expect, beforeEach } from 'vitest';
import {
  applyAccessibilityPreferences,
  applyCachedAccessibilityPreferences,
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
