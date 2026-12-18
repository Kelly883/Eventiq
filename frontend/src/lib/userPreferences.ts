import { api } from './api';
import { hasAuthToken } from '../features/auth/services/authTokenStorage';

/**
 * App-wide application of saved user preferences.
 *
 * Accessibility + language preferences used to be save-only: the settings
 * pages persisted them server-side but nothing ever applied them, so font
 * size / high contrast / reduced motion / language had no visible effect.
 * This module is the single apply path, used:
 *   - at boot (cached copy, before first paint — see main.jsx),
 *   - after login / session restore (loadAndApplyUserPreferences, called
 *     from AuthContext whenever a user becomes authenticated),
 *   - immediately on save in the settings pages.
 */

export interface AccessibilityPreferences {
  fontSize: number;
  highContrast: boolean;
  screenReaderOptimized: boolean;
  focusIndicatorEnhanced: boolean;
  motionReduced: boolean;
  lineHeight: number;
  letterSpacing: number;
  wordSpacing: number;
  colorBlindnessMode: string;
}

export const ACCESSIBILITY_DEFAULTS: AccessibilityPreferences = {
  fontSize: 16,
  highContrast: false,
  screenReaderOptimized: false,
  focusIndicatorEnhanced: false,
  motionReduced: false,
  lineHeight: 1.5,
  letterSpacing: 0,
  wordSpacing: 0,
  colorBlindnessMode: 'none',
};

const A11Y_CACHE_KEY = 'eventiq-accessibility-preferences';
const LANGUAGE_CACHE_KEY = 'language';
const LOCALE_CACHE_KEY = 'eventiq-locale';

const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, num)) : fallback;
};

export function normalizeAccessibilityPreferences(
  raw: Partial<AccessibilityPreferences> | null | undefined,
): AccessibilityPreferences {
  const data = raw ?? {};
  return {
    fontSize: clamp(data.fontSize, 12, 24, ACCESSIBILITY_DEFAULTS.fontSize),
    highContrast: Boolean(data.highContrast),
    screenReaderOptimized: Boolean(data.screenReaderOptimized),
    focusIndicatorEnhanced: Boolean(data.focusIndicatorEnhanced),
    motionReduced: Boolean(data.motionReduced),
    lineHeight: clamp(data.lineHeight, 1, 2, ACCESSIBILITY_DEFAULTS.lineHeight),
    letterSpacing: clamp(data.letterSpacing, 0, 0.2, 0),
    wordSpacing: clamp(data.wordSpacing, 0, 0.2, 0),
    colorBlindnessMode:
      typeof data.colorBlindnessMode === 'string' ? data.colorBlindnessMode : 'none',
  };
}

/**
 * Apply accessibility preferences to the document root: root font size
 * (so every rem-based size in the app scales), CSS variables consumed by
 * index.css, and data attributes that index.css keys high-contrast /
 * reduced-motion / enhanced-focus / color-blindness rules off.
 */
export function applyAccessibilityPreferences(
  raw: Partial<AccessibilityPreferences> | null | undefined,
): AccessibilityPreferences {
  const prefs = normalizeAccessibilityPreferences(raw);
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    root.style.fontSize = `${prefs.fontSize}px`;
    root.style.setProperty('--a11y-font-size', `${prefs.fontSize}px`);
    root.style.setProperty('--font-size-base', `${prefs.fontSize / 16}rem`);
    root.style.setProperty('--a11y-line-height', String(prefs.lineHeight));
    root.style.setProperty('--line-height-normal', String(prefs.lineHeight));
    root.style.setProperty('--a11y-letter-spacing', `${prefs.letterSpacing}em`);
    root.style.setProperty('--a11y-word-spacing', `${prefs.wordSpacing}em`);
    root.dataset.highContrast = String(prefs.highContrast);
    root.dataset.reducedMotion = String(prefs.motionReduced);
    root.dataset.focusEnhanced = String(prefs.focusIndicatorEnhanced);
    root.dataset.screenReaderOptimized = String(prefs.screenReaderOptimized);
    root.dataset.colorBlindness = prefs.colorBlindnessMode;
    root.classList.toggle('a11y-high-contrast', prefs.highContrast);
    root.classList.toggle('a11y-reduced-motion', prefs.motionReduced);
  }
  try {
    localStorage.setItem(A11Y_CACHE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage unavailable — prefs still applied for this session.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('eventiq:accessibility-changed', { detail: prefs }));
  }
  return prefs;
}

/** Boot path: apply the last-known prefs before first paint (no flash). */
export function applyCachedAccessibilityPreferences(): void {
  try {
    const cached = localStorage.getItem(A11Y_CACHE_KEY);
    if (cached) applyAccessibilityPreferences(JSON.parse(cached));
  } catch {
    // Corrupt cache must never block boot.
  }
}

export function isReducedMotionPreferred(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.dataset.reducedMotion === 'true') {
    return true;
  }
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** BCP-47 locale for Intl formatters, from the saved language/region. */
export function getCurrentLocale(): string {
  try {
    const stored = localStorage.getItem(LOCALE_CACHE_KEY) || localStorage.getItem(LANGUAGE_CACHE_KEY);
    if (stored) return stored;
  } catch {
    // fall through
  }
  if (typeof document !== 'undefined' && document.documentElement?.lang) {
    return document.documentElement.lang;
  }
  return 'en';
}

/**
 * Apply a language preference everywhere it matters: i18next (dynamic
 * import avoids a cycle — i18n config does not import this module),
 * localStorage (i18next detector cache), <html lang/dir>, and the locale
 * used by Intl formatters. Unsupported codes still set lang/locale for
 * formatting; i18next falls back to English strings.
 */
export async function applyLanguagePreference(
  language: string | null | undefined,
  region?: string | null,
): Promise<void> {
  if (!language || typeof language !== 'string') return;
  const locale = region ? `${language}-${region}` : language;
  try {
    localStorage.setItem(LANGUAGE_CACHE_KEY, language);
    localStorage.setItem(LOCALE_CACHE_KEY, locale);
  } catch {
    // ignore
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
    document.documentElement.dir = ['ar', 'he', 'ur'].includes(language) ? 'rtl' : 'ltr';
  }
  try {
    const { applyLanguagePreference: applyI18nLanguage } = await import(
      '../features/accessibility-localization/i18n/config'
    );
    await applyI18nLanguage(language);
  } catch {
    // i18n not ready yet; boot init reads the cached language.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('eventiq:language-changed', { detail: { language, locale } }));
  }
}

/**
 * Fetch + apply both preference sets for the authenticated user. The api
 * client attaches the Authorization bearer header, so this works for
 * token auth (the old boot fetch sent no header and always 401'd).
 * Best-effort: failures leave cached/default prefs in place.
 */
export async function loadAndApplyUserPreferences(): Promise<void> {
  if (typeof window === 'undefined' || !hasAuthToken()) return;
  const [a11y, language] = await Promise.allSettled([
    api.get('/users/me/accessibility-preferences'),
    api.get('/users/me/language-preferences'),
  ]);
  if (a11y.status === 'fulfilled') {
    applyAccessibilityPreferences(a11y.value.data ?? {});
  }
  if (language.status === 'fulfilled') {
    const data = language.value.data ?? {};
    await applyLanguagePreference(data.language, data.region);
  }
}
