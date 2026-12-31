import i18n from 'i18next'

import { initReactI18next } from 'react-i18next'
import LanguageDetector, { type DetectorOptions } from 'i18next-browser-languagedetector'

import enTranslation from './locales/en/translation.json'
import esTranslation from './locales/es/translation.json'
import frTranslation from './locales/fr/translation.json'
import deTranslation from './locales/de/translation.json'
import ptTranslation from './locales/pt/translation.json'
import zhTranslation from './locales/zh/translation.json'
import jaTranslation from './locales/ja/translation.json'
import arTranslation from './locales/ar/translation.json'
import heTranslation from './locales/he/translation.json'
import { getAuthToken } from '../../auth/services/authTokenStorage'

const BUNDLED = ['en', 'es', 'fr', 'de', 'pt', 'zh', 'ja', 'ar', 'he']

// PRD step 52: supported/default languages are env-configurable, bounded
// to the bundles that actually ship (an env typo cannot offer a language
// with no translations).
const envSupported = (import.meta.env?.VITE_SUPPORTED_LANGUAGES as string | undefined)
  ?.split(',')
  .map((l) => l.trim())
  .filter((l) => BUNDLED.includes(l))
export const SUPPORTED_LANGUAGES =
  envSupported && envSupported.length > 0 ? envSupported : BUNDLED

const envDefault = import.meta.env?.VITE_DEFAULT_LANGUAGE as string | undefined
const DEFAULT_LANGUAGE =
  envDefault && SUPPORTED_LANGUAGES.includes(envDefault) ? envDefault : 'en'

const FALLBACK_LANGUAGE = DEFAULT_LANGUAGE
const NAMESPACE = 'translation'

const RTL_LANGUAGES = new Set(['ar', 'he', 'ur'])

function isRtlLanguage(language?: string | null) {
  if (!language) return false
  return RTL_LANGUAGES.has(String(language))
}

function applyDirToDocument(language?: string | null) {
  const dir = isRtlLanguage(language) ? 'rtl' : 'ltr'
  // document root
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('dir', dir)
  }
}

async function fetchUserPreferredLanguage() {
  // Best-effort: only honored when the session is authenticated and a
  // language preference exists. Falls back to null otherwise.
  // Canonical user language preferences endpoint (see Localization feature routes).
  const rawBase = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
  const normalizedBase = rawBase.endsWith('/api') ? rawBase : rawBase ? `${rawBase}/api` : '';
  const url = `${normalizedBase}/users/me/language-preferences`

  try {
    // Bearer header required: token auth is not cookie auth, and without
    // it this fetch always 401'd and the saved language never applied.
    const token = getAuthToken()
    const res = await fetch(url, {
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    })

    if (!res.ok) return null
    const data = await res.json()

    const lang = data?.language
    if (typeof lang !== 'string') return null
    return SUPPORTED_LANGUAGES.includes(lang) ? lang : null
  } catch {
    return null
  }
}

export const detectorOptions: DetectorOptions = {
  // No 'querystring' detector and no detector cache: an attacker link
  // (?lng=ar) must not persistently change a victim's UI language/RTL
  // direction. Only an explicit user selection persists, via
  // applyLanguagePreference() writing localStorage directly; the
  // detector still READS that saved value on boot.
  order: ['localStorage', 'navigator'],
  caches: [],
  lookupLocalStorage: 'language',
  // i18next-browser-languagedetector doesn't support async detection hooks directly
  // so we'll complement it via init()'s detection step below.
}

const resources = {
  en: { [NAMESPACE]: enTranslation },
  es: { [NAMESPACE]: esTranslation },
  fr: { [NAMESPACE]: frTranslation },
  de: { [NAMESPACE]: deTranslation },
  pt: { [NAMESPACE]: ptTranslation },
  zh: { [NAMESPACE]: zhTranslation },
  ja: { [NAMESPACE]: jaTranslation },
  ar: { [NAMESPACE]: arTranslation },
  he: { [NAMESPACE]: heTranslation },
}

// Initializes i18next for feature-scoped translations.
export async function initAccessibilityLocalizationI18n() {
  if (i18n.isInitialized) return i18n

  i18n
    .use(initReactI18next)
    .use(LanguageDetector)

  i18n.on('languageChanged', (lng) => {
    applyDirToDocument(lng)
  })

  // Apply initial dir immediately (best-effort based on current language).
  applyDirToDocument(
    typeof window !== 'undefined'
      ? (localStorage.getItem('language') as string | null)
      : null,
  )

  i18n.init({
    defaultNS: NAMESPACE,
    ns: [NAMESPACE],
    resources,
    fallbackLng: FALLBACK_LANGUAGE,
    supportedLngs: SUPPORTED_LANGUAGES,
    // Allow regional codes (e.g. 'es-MX') to match a base supported language ('es').
    nonExplicitSupportedLngs: true,

    interpolation: {
      escapeValue: false,
    },

    detection: detectorOptions,
  } as any)

  // Complement detection with user preferences API (async best-effort).
  const preferred = await fetchUserPreferredLanguage()
  if (preferred) {
    await i18n.changeLanguage(preferred)
  } else {
    // Ensure it still uses detected language or fallback.
    await i18n.changeLanguage(i18n.language || DEFAULT_LANGUAGE)
  }

  return i18n
}


/** Languages with a bundled translation file — the only ones the UI offers. */
export const BUNDLED_LANGUAGES = SUPPORTED_LANGUAGES

/**
 * Apply a saved/chosen language now (on save, login, or boot). Initializes
 * i18next first if needed; unsupported codes fall back to English strings
 * but still set <html lang/dir> via the languageChanged handler + caller.
 */
export async function applyLanguagePreference(language: string): Promise<void> {
  if (!language) return
  try { localStorage.setItem('language', language) } catch { /* ignore */ }
  applyDirToDocument(language)
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = language
  }
  if (!i18n.isInitialized) {
    await initAccessibilityLocalizationI18n()
  }
  if (i18n.language !== language) {
    await i18n.changeLanguage(SUPPORTED_LANGUAGES.includes(language) ? language : FALLBACK_LANGUAGE)
  }
}
