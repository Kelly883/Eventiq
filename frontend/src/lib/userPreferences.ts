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
const DATE_FORMAT_CACHE_KEY = 'eventiq-date-format';
const TIME_FORMAT_CACHE_KEY = 'eventiq-time-format';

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
  options: { cache?: boolean } = {},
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
    // Preview applies (settings page, before Save) must not write the
    // boot cache: an unsaved preview used to survive reload as if saved.
    if (options.cache !== false) {
      localStorage.setItem(A11Y_CACHE_KEY, JSON.stringify(prefs));
    }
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
  options: { cache?: boolean } = {},
): Promise<void> {
  if (!language || typeof language !== 'string') return;
  const locale = region ? `${language}-${region}` : language;
  try {
    // Preview applies (language page, before Save) must not write the
    // boot cache, mirroring accessibility preview.
    if (options.cache !== false) {
      localStorage.setItem(LANGUAGE_CACHE_KEY, language);
      localStorage.setItem(LOCALE_CACHE_KEY, locale);
    }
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


/** Saved date pattern (MM/DD/YYYY | DD/MM/YYYY | YYYY-MM-DD), if any. */
export function getSavedDateFormat(): string | null {
  try {
    return localStorage.getItem(DATE_FORMAT_CACHE_KEY);
  } catch {
    return null;
  }
}

export function cacheDateTimeFormats(dateFormat?: string | null, timeFormat?: string | null): void {
  try {
    if (dateFormat) localStorage.setItem(DATE_FORMAT_CACHE_KEY, dateFormat);
    if (timeFormat) localStorage.setItem(TIME_FORMAT_CACHE_KEY, timeFormat);
  } catch {
    // ignore
  }
}

/**
 * Format a date with the user's saved date pattern + locale. The
 * Language & Region page saved dateFormat for a long time while every
 * screen hardcoded en-US; dashboard/ticket dates now go through here.
 * Without a saved pattern, falls back to a locale medium date.
 */
export function formatUserDate(
  value: string | Date | null | undefined,
  options: { withTime?: boolean } = {},
): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pattern = getSavedDateFormat();
  let datePart: string;
  if (pattern === 'MM/DD/YYYY' || pattern === 'DD/MM/YYYY' || pattern === 'YYYY-MM-DD') {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = String(date.getFullYear());
    datePart =
      pattern === 'MM/DD/YYYY' ? `${mm}/${dd}/${yyyy}`
      : pattern === 'DD/MM/YYYY' ? `${dd}/${mm}/${yyyy}`
      : `${yyyy}-${mm}-${dd}`;
  } else {
    datePart = new Intl.DateTimeFormat(getCurrentLocale(), {
      month: 'short', day: 'numeric', year: 'numeric',
    }).format(date);
  }
  if (!options.withTime) return datePart;
  let hour12: boolean | undefined;
  try {
    const tf = localStorage.getItem(TIME_FORMAT_CACHE_KEY);
    if (tf === '24-hour') hour12 = false;
    if (tf === '12-hour') hour12 = true;
  } catch { /* ignore */ }
  const timePart = new Intl.DateTimeFormat(getCurrentLocale(), {
    hour: 'numeric', minute: '2-digit', hour12,
  }).format(date);
  return `${datePart}, ${timePart}`;
}

/**
 * Logout: drop every cached preference and reset the document to
 * defaults, so the next user on this browser does not inherit the
 * previous user's font size / contrast / language / date format.
 */
export function clearUserPreferencesCache(): void {
  try {
    localStorage.removeItem(A11Y_CACHE_KEY);
    localStorage.removeItem(LANGUAGE_CACHE_KEY);
    localStorage.removeItem(LOCALE_CACHE_KEY);
    localStorage.removeItem(DATE_FORMAT_CACHE_KEY);
    localStorage.removeItem(TIME_FORMAT_CACHE_KEY);
  } catch {
    // ignore
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    root.style.fontSize = '';
    root.style.removeProperty('--a11y-font-size');
    root.style.removeProperty('--font-size-base');
    root.style.removeProperty('--a11y-line-height');
    root.style.removeProperty('--line-height-normal');
    root.style.removeProperty('--a11y-letter-spacing');
    root.style.removeProperty('--a11y-word-spacing');
    delete root.dataset.highContrast;
    delete root.dataset.reducedMotion;
    delete root.dataset.focusEnhanced;
    delete root.dataset.screenReaderOptimized;
    delete root.dataset.colorBlindness;
    root.classList.remove('a11y-high-contrast', 'a11y-reduced-motion');
    root.lang = 'en';
    root.dir = 'ltr';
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
    cacheDateTimeFormats(data.dateFormat, data.timeFormat);
    await applyLanguagePreference(data.language, data.region);
  }
}
