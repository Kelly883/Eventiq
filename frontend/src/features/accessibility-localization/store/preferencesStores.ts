import { create } from 'zustand';
import { api } from '../../../lib/api';
import {
  ACCESSIBILITY_DEFAULTS,
  applyAccessibilityPreferences,
  applyLanguagePreference,
  cacheDateTimeFormats,
  getCurrentLocale as getCachedLocale,
  normalizeAccessibilityPreferences,
  type AccessibilityPreferences,
} from '../../../lib/userPreferences';
import { SUPPORTED_LANGUAGES } from '../i18n/config';

/**
 * PRD step 241 — formal Zustand stores for accessibility, localization,
 * and device sync, so the settings pages no longer fetch/persist
 * themselves. The apply path stays in lib/userPreferences (boot cache,
 * DOM/CSS variables, i18next, RTL); these stores own the server state
 * and delegate applying to it.
 *
 * Deviations from the PRD text, by design:
 * - Accessibility edits are a live PREVIEW with explicit Save/Discard
 *   (established hardening: an unsaved preview must not persist via the
 *   boot cache). updateAccessibilitySetting() previews;
 *   saveAccessibilityPreferences() PATCHes the whole set. There is no
 *   per-key auto-save.
 * - There are no multi-device localization endpoints
 *   (/users/me/devices* do not exist). The device store wraps the one
 *   real device — this browser's offline ticket sync — and does not
 *   fake a device list, bulk sync, or 30s polling. syncAllDevices() /
 *   syncDevice() run this device's real offline sync.
 */

const errorMessage = (err: unknown, fallback: string): string => {
  const e = err as { response?: { data?: { message?: string } }; message?: string };
  return e?.response?.data?.message || fallback;
};

/* PRD 323: plain-language settings errors — status-specific copy, no
 * raw server/network text in the UI. */
type SettingsApiError = {
  response?: { status?: number; data?: { errors?: Record<string, string[]> } };
  code?: string;
  message?: string;
} | null;

const statusOf = (err: unknown): number | null =>
  (err as SettingsApiError)?.response?.status ?? null;

const isTimeout = (err: unknown): boolean => {
  const e = err as SettingsApiError;
  return e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message ?? '');
};

const validationErrors = (err: unknown): Record<string, string[]> | null => {
  const errors = (err as SettingsApiError)?.response?.data?.errors;
  return errors && typeof errors === 'object' ? errors : null;
};

const accessibilityLoadError = (err: unknown): string => {
  if (isTimeout(err)) return 'Connection timeout. Check your internet and try again.';
  switch (statusOf(err)) {
    case 401: return 'Sign in to customize accessibility preferences.';
    case 403: return 'Access Denied. You do not have permission to customize accessibility preferences.';
    case 429: return 'Too many changes, please wait a moment and try again.';
    default:
      return (statusOf(err) ?? 0) >= 500
        ? 'Service temporarily unavailable. Please try again later.'
        : 'Unable to load accessibility preferences. Please refresh and try again.';
  }
};

const languageLoadError = (err: unknown): string => {
  if (isTimeout(err)) return 'Connection timeout. Check your internet and try again.';
  switch (statusOf(err)) {
    case 401: return 'Sign in to change language preferences.';
    case 403: return 'Access Denied. You do not have permission to change language preferences.';
    case 429: return 'Too many language changes, please wait a moment and try again.';
    default:
      return (statusOf(err) ?? 0) >= 500
        ? 'Service temporarily unavailable. Please try again later.'
        : 'Unable to load your saved language preferences.';
  }
};

/* ------------------------------------------------------------------ */
/* Accessibility preferences                                           */
/* ------------------------------------------------------------------ */

interface AccessibilityStore {
  /** Current (possibly unsaved preview) preferences shown in the form. */
  preferences: AccessibilityPreferences;
  /** Last server-saved preferences. */
  savedPreferences: AccessibilityPreferences;
  isLoading: boolean;
  isSaving: boolean;
  error: string | null;
  /** True once a load succeeded; saving is blocked until then so the
   *  defaults form can never overwrite real saved preferences. */
  loaded: boolean;
  isDirty: boolean;
  loadAccessibilityPreferences: () => Promise<void>;
  updateAccessibilitySetting: <K extends keyof AccessibilityPreferences>(
    key: K,
    value: AccessibilityPreferences[K],
  ) => void;
  saveAccessibilityPreferences: () => Promise<void>;
  resetToDefaults: () => void;
  discardChanges: () => void;
  /** Leaving the page without saving discards the preview. */
  revertPreview: () => void;
  resetStore: () => void;
}

const accessibilityInitial = {
  preferences: ACCESSIBILITY_DEFAULTS,
  savedPreferences: ACCESSIBILITY_DEFAULTS,
  isLoading: false,
  isSaving: false,
  error: null as string | null,
  loaded: false,
  isDirty: false,
};

let accessibilityLoadInFlight: Promise<void> | null = null;

export const useAccessibilityPreferencesStore = create<AccessibilityStore>()((set, get) => ({
  ...accessibilityInitial,

  loadAccessibilityPreferences: () => {
    if (accessibilityLoadInFlight) return accessibilityLoadInFlight;
    set({ isLoading: true, error: null });
    const run = (async () => {
      try {
        const response = await api.get('/users/me/accessibility-preferences');
        const loaded = normalizeAccessibilityPreferences(response.data ?? {});
        set({
          preferences: loaded,
          savedPreferences: loaded,
          loaded: true,
          isDirty: false,
          error: null,
        });
        applyAccessibilityPreferences(loaded);
      } catch (err) {
        // Keep loaded=false: the page blocks the form rather than
        // presenting defaults as the user's saved values.
        set({
          loaded: false,
          error: accessibilityLoadError(err),
        });
        throw err;
      } finally {
        set({ isLoading: false });
      }
    })();
    accessibilityLoadInFlight = run;
    void run.catch(() => undefined).finally(() => {
      if (accessibilityLoadInFlight === run) accessibilityLoadInFlight = null;
    });
    return run;
  },

  updateAccessibilitySetting: (key, value) => {
    const next = { ...get().preferences, [key]: value };
    // Live preview app-wide (not cached); Save persists server-side.
    applyAccessibilityPreferences(next, { cache: false });
    set({
      preferences: next,
      isDirty: JSON.stringify(next) !== JSON.stringify(get().savedPreferences),
    });
  },

  saveAccessibilityPreferences: async () => {
    const { loaded, preferences } = get();
    if (!loaded) return;
    set({ isSaving: true });
    try {
      await api.patch('/users/me/accessibility-preferences/update', preferences);
      set({ savedPreferences: preferences, isDirty: false, error: null });
      applyAccessibilityPreferences(preferences);
    } catch (err) {
      const errors = statusOf(err) === 422 ? validationErrors(err) : null;
      if (errors) {
        // PRD 323: a validation rejection reverts the preview to the
        // saved values and explains the accepted range.
        const saved = get().savedPreferences;
        const message = errors.fontSize
          ? 'Font size must be between 12px and 24px.'
          : errors.lineHeight
            ? 'Line height must be between 1.0 and 2.0.'
            : (Object.values(errors).flat()[0] ?? 'That setting is not valid.');
        applyAccessibilityPreferences(saved);
        set({ preferences: saved, isDirty: false, error: message });
      } else {
        // Preview stays visible but remains unsaved (pending) — the
        // page offers Retry; say so honestly.
        set({ error: 'Failed to save setting. Your changes are pending and not saved yet.' });
      }
      throw err;
    } finally {
      set({ isSaving: false });
    }
  },

  resetToDefaults: () => {
    // Keep the stored screenReaderOptimized value: its toggle was
    // removed (it changed nothing), but saving must not silently
    // reset a value the server holds.
    const next = {
      ...ACCESSIBILITY_DEFAULTS,
      screenReaderOptimized: get().savedPreferences.screenReaderOptimized,
    };
    applyAccessibilityPreferences(next, { cache: false });
    set({
      preferences: next,
      isDirty: JSON.stringify(next) !== JSON.stringify(get().savedPreferences),
    });
  },

  discardChanges: () => {
    const saved = get().savedPreferences;
    applyAccessibilityPreferences(saved);
    set({ preferences: saved, isDirty: false });
  },

  revertPreview: () => {
    // Only revert a preview we actually loaded; on load failure the
    // defaults must not overwrite the user's real prefs.
    if (!get().loaded) return;
    get().discardChanges();
  },

  resetStore: () => set({ ...accessibilityInitial }),
}));

/* ------------------------------------------------------------------ */
/* Localization preferences                                            */
/* ------------------------------------------------------------------ */

export interface LocalizationPreferences {
  language: string;
  region: string;
  dateFormat: string;
  timeFormat: string;
  currency: string;
  numberFormat: string;
  rtlEnabled: boolean;
}

export const LOCALIZATION_DEFAULTS: LocalizationPreferences = {
  language: 'en',
  region: 'US',
  dateFormat: 'MM/DD/YYYY',
  timeFormat: '12-hour',
  currency: 'USD',
  numberFormat: 'period',
  rtlEnabled: false,
};

// RTL is derived from the language by the backend; mirror that here so
// the saved payload reflects what will actually be stored. 'ar' and
// 'he' among the bundled languages are RTL.
const RTL_LANGUAGES = new Set(['ar', 'he']);

interface LocalizationStore {
  preferences: LocalizationPreferences;
  savedPreferences: LocalizationPreferences;
  isLoading: boolean;
  isSaving: boolean;
  loadError: string | null;
  saveError: string | null;
  saved: boolean;
  loaded: boolean;
  loadLocalizationPreferences: () => Promise<void>;
  updateLanguage: (code: string) => void;
  updateLocaleFormat: <K extends keyof LocalizationPreferences>(
    key: K,
    value: LocalizationPreferences[K],
  ) => void;
  saveLocalizationPreferences: () => Promise<void>;
  revertLanguagePreview: () => void;
  getCurrentLocale: () => string;
  resetStore: () => void;
}

const localizationInitial = {
  preferences: LOCALIZATION_DEFAULTS,
  savedPreferences: LOCALIZATION_DEFAULTS,
  isLoading: false,
  isSaving: false,
  loadError: null as string | null,
  saveError: null as string | null,
  saved: false,
  loaded: false,
};

let localizationLoadInFlight: Promise<void> | null = null;

export const useLocalizationPreferencesStore = create<LocalizationStore>()((set, get) => ({
  ...localizationInitial,

  loadLocalizationPreferences: () => {
    if (localizationLoadInFlight) return localizationLoadInFlight;
    set({ isLoading: true, loadError: null });
    const run = (async () => {
      try {
        const response = await api.get('/users/me/language-preferences');
        const data = response.data ?? {};
        const loadedPrefs = {
            // A previously-saved language without a bundle displays as en.
            language: SUPPORTED_LANGUAGES.includes(data.language) ? data.language : 'en',
            region: data.region ?? LOCALIZATION_DEFAULTS.region,
            dateFormat: data.dateFormat ?? LOCALIZATION_DEFAULTS.dateFormat,
            timeFormat: data.timeFormat ?? LOCALIZATION_DEFAULTS.timeFormat,
            currency: data.currency ?? LOCALIZATION_DEFAULTS.currency,
            numberFormat: data.numberFormat ?? LOCALIZATION_DEFAULTS.numberFormat,
            rtlEnabled: data.rtlEnabled ?? false,
          };
        set({
          preferences: loadedPrefs,
          savedPreferences: loadedPrefs,
          loaded: true,
          loadError: null,
        });
        // Step 241 startup load applies immediately (i18next, RTL,
        // date/time formats), not only when the settings page opens.
        cacheDateTimeFormats(loadedPrefs.dateFormat, loadedPrefs.timeFormat);
        await applyLanguagePreference(loadedPrefs.language, loadedPrefs.region);
      } catch (err) {
        // Do not present defaults as if they were the saved values.
        set({ loaded: false, loadError: languageLoadError(err) });
        throw err;
      } finally {
        set({ isLoading: false });
      }
    })();
    localizationLoadInFlight = run;
    void run.catch(() => undefined).finally(() => {
      if (localizationLoadInFlight === run) localizationLoadInFlight = null;
    });
    return run;
  },

  updateLanguage: (code) => {
    set((state) => ({
      saved: false,
      preferences: { ...state.preferences, language: code, rtlEnabled: RTL_LANGUAGES.has(code) },
    }));
    // PRD 269: live preview app-wide (i18next + dir) before Save;
    // not cached, reverted on leave without saving.
    void applyLanguagePreference(code, get().preferences.region, { cache: false });
  },

  revertLanguagePreview: () => {
    const { preferences, savedPreferences } = get();
    if (preferences.language === savedPreferences.language) return;
    set({ preferences: savedPreferences, saved: false });
    void applyLanguagePreference(savedPreferences.language, savedPreferences.region, { cache: false });
  },

  updateLocaleFormat: (key, value) => {
    set((state) => ({
      saved: false,
      preferences: { ...state.preferences, [key]: value },
    }));
  },

  saveLocalizationPreferences: async () => {
    const { preferences } = get();
    set({ isSaving: true, saveError: null, saved: false });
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
      set({ saved: true, savedPreferences: preferences });
    } catch (err) {
      const errors = statusOf(err) === 422 ? validationErrors(err) : null;
      if (errors) {
        // PRD 323: validation rejections revert the offending field
        // to its saved value and explain the valid options.
        const saved = get().savedPreferences;
        const current = get().preferences;
        if (errors.language) {
          set({
            preferences: { ...current, language: saved.language, rtlEnabled: saved.rtlEnabled },
            saveError: 'Language not supported. Please choose a supported language.',
          });
          void applyLanguagePreference(saved.language, saved.region, { cache: false });
        } else if (errors.dateFormat) {
          set({
            preferences: { ...current, dateFormat: saved.dateFormat },
            saveError: 'Invalid date format. Use MM/DD/YYYY, DD/MM/YYYY, or YYYY-MM-DD.',
          });
        } else if (errors.timeFormat) {
          set({
            preferences: { ...current, timeFormat: saved.timeFormat },
            saveError: 'Invalid time format. Use 12-hour or 24-hour.',
          });
        } else {
          set({
            preferences: saved,
            saveError: Object.values(errors).flat()[0] ?? 'That setting is not valid.',
          });
        }
      } else {
        // Keep the selection pending so Retry can save it as-is.
        set({ saveError: 'Failed to save language preferences. Your changes are pending and were not saved.' });
      }
      throw err;
    } finally {
      set({ isSaving: false });
    }
  },

  getCurrentLocale: () => getCachedLocale(),

  resetStore: () => set({ ...localizationInitial }),
}));

/* ------------------------------------------------------------------ */
/* Device sync (this device's real offline ticket sync)                */
/* ------------------------------------------------------------------ */

export interface DeviceInfo {
  id: string;
  name: string;
  type: string;
  language: string;
  accessibility?: Partial<AccessibilityPreferences>;
  lastSyncTime: string | null;
  syncStatus: 'synced' | 'pending' | 'error';
  syncMessage?: string;
}

export interface DeviceSyncSnapshot {
  isSyncing: boolean;
  syncError: string | null;
  ticketsCount: number;
  lastSyncedAt: string | null;
  syncVersion: number;
  isStale: boolean;
}

interface DeviceSyncStore extends DeviceSyncSnapshot {
  devices: DeviceInfo[];
  isLoading: boolean;
  syncingDeviceId: string | null;
  error: string | null;
  loadDevices: () => void;
  setSyncSnapshot: (snapshot: DeviceSyncSnapshot) => void;
  registerSyncHandler: (handler: (() => Promise<boolean | void>) | null) => void;
  syncAllDevices: () => Promise<boolean>;
  syncDevice: (deviceId: string) => Promise<boolean>;
  resetStore: () => void;
}

// The real sync implementation lives in the useOfflineSync hook
// (IndexedDB paging, tombstones, auto-sync). The page registers it
// here so store actions run the genuine sync instead of a copy.
let syncHandler: (() => Promise<boolean | void>) | null = null;

const buildThisDevice = (snapshot: DeviceSyncSnapshot): DeviceInfo => {
  let cachedA11y: Partial<AccessibilityPreferences> | null = null;
  try {
    cachedA11y = JSON.parse(localStorage.getItem('eventiq-accessibility-preferences') || 'null');
  } catch {
    cachedA11y = null;
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const type = /Mobi|Android|iPhone/.test(ua)
    ? 'phone'
    : /iPad|Tablet/.test(ua)
      ? 'tablet'
      : 'desktop';
  const offline = typeof navigator !== 'undefined' && !navigator.onLine;
  const syncStatus: DeviceInfo['syncStatus'] = snapshot.syncError
    ? 'error'
    : snapshot.isSyncing || snapshot.isStale || !snapshot.lastSyncedAt || offline
      ? 'pending'
      : 'synced';
  return {
    id: 'this-device',
    name: 'This device',
    type,
    language:
      (typeof document !== 'undefined' && document.documentElement.lang) ||
      (typeof navigator !== 'undefined' ? navigator.language : 'en'),
    accessibility: cachedA11y ?? undefined,
    lastSyncTime: snapshot.lastSyncedAt,
    syncStatus,
    syncMessage: snapshot.syncError
      || (offline
        ? 'Pending sync — will sync when you are back online.'
        : snapshot.isStale ? 'Cached tickets are stale' : undefined),
  };
};

const deviceInitial: DeviceSyncSnapshot & {
  devices: DeviceInfo[];
  isLoading: boolean;
  syncingDeviceId: string | null;
  error: string | null;
} = {
  devices: [],
  isLoading: false,
  isSyncing: false,
  syncingDeviceId: null,
  error: null,
  syncError: null,
  ticketsCount: 0,
  lastSyncedAt: null,
  syncVersion: 0,
  isStale: true,
};

export const useDeviceSyncStore = create<DeviceSyncStore>()((set, get) => ({
  ...deviceInitial,

  loadDevices: () => {
    // No /users/me/devices endpoint exists; the honest device list is
    // this browser, described from its real offline-sync snapshot.
    set({ devices: [buildThisDevice(get())], isLoading: false });
  },

  setSyncSnapshot: (snapshot) => {
    set({ ...snapshot, error: snapshot.syncError, devices: [buildThisDevice(snapshot)] });
  },

  registerSyncHandler: (handler) => {
    syncHandler = handler;
  },

  syncDevice: async (deviceId) => {
    if (deviceId !== 'this-device') {
      set({ error: 'Only this device can be synced from here.' });
      return false;
    }
    if (!syncHandler) {
      set({ error: 'Offline sync is not available on this page yet.' });
      return false;
    }
    set({ syncingDeviceId: deviceId, error: null });
    try {
      const ok = await syncHandler();
      if (ok === false) {
        const message = get().syncError ?? 'Sync failed. Please try again.';
        set({
          error: message,
          devices: [buildThisDevice({ ...get(), syncError: message })],
        });
      }
      return ok !== false;
    } catch (err) {
      const message = errorMessage(err, 'Sync failed');
      set({
        error: message,
        devices: [buildThisDevice({ ...get(), syncError: message })],
      });
      return false;
    } finally {
      set({ syncingDeviceId: null });
    }
  },

  syncAllDevices: async () => {
    // One real device: bulk sync is this device's sync, not a fake
    // POST /users/me/devices/sync-all.
    return get().syncDevice('this-device');
  },

  resetStore: () => {
    syncHandler = null;
    set({ ...deviceInitial });
  },
}));
