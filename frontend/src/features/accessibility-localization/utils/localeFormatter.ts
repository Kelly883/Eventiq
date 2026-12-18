export type LocaleFormattingPreferences = {
  locale?: string
  dateFormat?: Intl.DateTimeFormatOptions
  timeFormat?: Intl.DateTimeFormatOptions
  numberFormat?: Intl.NumberFormatOptions
}

function resolveLocale(preferredLocale?: string) {
  if (preferredLocale) return preferredLocale
  // Default to the user's saved language/region (set by
  // lib/userPreferences.applyLanguagePreference) instead of browser locale.
  try {
    const stored = localStorage.getItem('eventiq-locale') || localStorage.getItem('language')
    if (stored) return stored
  } catch { /* ignore */ }
  if (typeof document !== 'undefined' && document.documentElement?.lang) {
    return document.documentElement.lang
  }
  return undefined
}

export function formatDate(
  value: Date | string | number | null | undefined,
  prefs: LocaleFormattingPreferences,
): string {
  if (value === null || value === undefined) return ''
  const locale = resolveLocale(prefs.locale)

  try {
    const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : value
    if (Number.isNaN(date.getTime())) return ''
    const dtf = new Intl.DateTimeFormat(locale, prefs.dateFormat)
    return dtf.format(date)
  } catch {
    return ''
  }
}

export function formatTime(
  value: Date | string | number | null | undefined,
  prefs: LocaleFormattingPreferences,
): string {
  if (value === null || value === undefined) return ''
  const locale = resolveLocale(prefs.locale)

  try {
    const date = typeof value === 'string' || typeof value === 'number' ? new Date(value) : value
    if (Number.isNaN(date.getTime())) return ''
    const dtf = new Intl.DateTimeFormat(locale, prefs.timeFormat)
    return dtf.format(date)
  } catch {
    return ''
  }
}

export function formatNumber(
  value: number | string | null | undefined,
  prefs: LocaleFormattingPreferences,
): string {
  if (value === null || value === undefined) return ''
  const locale = resolveLocale(prefs.locale)

  const num = typeof value === 'string' ? Number(value) : value
  if (Number.isNaN(num)) return ''

  const nf = new Intl.NumberFormat(locale, prefs.numberFormat)
  return nf.format(num)
}

