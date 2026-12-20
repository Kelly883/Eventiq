import { create } from 'zustand';
import { friendlyErrorMessage } from '../../../lib/friendlyError';
import {
  fetchApiKeys,
  createApiKey,
  revokeApiKey,
  fetchWebhooks,
  createWebhook as createWebhookRequest,
  deleteWebhook as deleteWebhookRequest,
  fetchApiLogs,
  testWebhook,
} from '../services/developerService';

/**
 * PRD step 242 — Zustand stores for the developer portal so
 * DeveloperPortalPage tabs no longer fetch themselves.
 *
 * Backend shapes (verified in code):
 * - GET /developer/api-keys|webhooks -> { data: [...] }
 * - POST /developer/api-keys -> { raw_key, api_key } (raw shown once)
 * - POST /developer/webhooks -> webhook incl. one-time `secret`
 * - GET /developer/api-logs is PAGE-paginated (Laravel paginate):
 *   { data: [...], meta: { current_page, last_page, per_page, total },
 *     links: { next, ... } } — not cursor-based, so fetchLogs(page)
 *   replaces and loadMore() appends the next page.
 *
 * Actions set `error` for display and rethrow so the page can toast
 * with the server's message exactly as before.
 */

type AnyRecord = Record<string, unknown> & { id?: number | string };

// PRD 304: banner errors are friendly — raw server 5xx/axios text never
// reaches the UI; validation messages still show as-is.
const errorMessage = (err: unknown, fallback: string): string =>
  friendlyErrorMessage(err as never, fallback, {
    403: 'Access Denied. You do not have permission to use the developer portal.',
    429: 'Too many requests. Please wait a moment and try again.',
    500: 'Something went wrong. Please try again later.',
  });

export interface RevealedSecret {
  name: string;
  rawKey: string;
  key: unknown;
}

/* ------------------------------------------------------------------ */
/* API keys                                                            */
/* ------------------------------------------------------------------ */

interface ApiKeysStore {
  keys: AnyRecord[];
  isLoading: boolean;
  isCreating: boolean;
  error: string | null;
  /** Full key shown once after creation; clearNewKey() removes it. */
  newlyCreatedKey: RevealedSecret | null;
  fetchKeys: (options?: { silent?: boolean }) => Promise<void>;
  createKey: (
    nameOrPayload: string | { name: string; scopes: string[]; expires_at?: string },
    scopes?: string[],
  ) => Promise<void>;
  revokeKey: (keyId: number | string) => Promise<void>;
  clearNewKey: () => void;
  clearError: () => void;
  resetStore: () => void;
}

const apiKeysInitial = {
  keys: [] as AnyRecord[],
  isLoading: true,
  isCreating: false,
  error: null as string | null,
  newlyCreatedKey: null as RevealedSecret | null,
};

export const useApiKeysStore = create<ApiKeysStore>()((set, get) => ({
  ...apiKeysInitial,

  fetchKeys: async (options) => {
    if (!options?.silent) set({ isLoading: true });
    try {
      const res = await fetchApiKeys();
      set({ keys: res.data?.data || [], error: null });
    } catch (err) {
      set({ error: errorMessage(err, 'Unable to load API keys.') });
      throw err;
    } finally {
      if (!options?.silent) set({ isLoading: false });
    }
  },

  createKey: async (nameOrPayload, scopes) => {
    const payload =
      typeof nameOrPayload === 'string'
        ? { name: nameOrPayload, scopes: scopes ?? [] }
        : nameOrPayload;
    set({ isCreating: true });
    try {
      const res = await createApiKey(payload);
      set({
        newlyCreatedKey: { name: payload.name, rawKey: res.data.raw_key, key: res.data.api_key },
        error: null,
      });
      // Refresh the list; a refresh failure must not hide the one-time
      // key, so it only sets the error banner.
      await get().fetchKeys({ silent: true }).catch(() => undefined);
    } catch (err) {
      set({ error: errorMessage(err, 'Could not create the API key.') });
      throw err;
    } finally {
      set({ isCreating: false });
    }
  },

  revokeKey: async (keyId) => {
    try {
      await revokeApiKey(keyId);
      // Reflect the revocation immediately, then refresh from server.
      set((state) => ({
        keys: state.keys.map((key) =>
          key.id === keyId ? { ...key, revoked_at: new Date().toISOString() } : key,
        ),
        error: null,
      }));
      await get().fetchKeys({ silent: true }).catch(() => undefined);
    } catch (err) {
      set({ error: errorMessage(err, 'Could not revoke the key.') });
      throw err;
    }
  },

  clearNewKey: () => set({ newlyCreatedKey: null }),
  clearError: () => set({ error: null }),

  resetStore: () => set({ ...apiKeysInitial }),
}));

/* ------------------------------------------------------------------ */
/* Webhooks                                                            */
/* ------------------------------------------------------------------ */

interface WebhooksStore {
  webhooks: AnyRecord[];
  isLoading: boolean;
  isCreating: boolean;
  error: string | null;
  /** One-time signing secret shown after creation. */
  newlyCreatedSecret: RevealedSecret | null;
  /** Webhook id with a test payload in flight, if any. */
  testingWebhookId: number | string | null;
  fetchWebhooks: (options?: { silent?: boolean }) => Promise<void>;
  createWebhook: (
    urlOrPayload:
      | string
      | { url: string; description?: string | null; subscribedEvents: string[] },
    events?: string[],
  ) => Promise<void>;
  deleteWebhook: (webhookId: number | string) => Promise<void>;
  sendTestPayload: (webhookId: number | string) => Promise<AnyRecord>;
  clearNewSecret: () => void;
  clearError: () => void;
  resetStore: () => void;
}

const webhooksInitial = {
  webhooks: [] as AnyRecord[],
  isLoading: true,
  isCreating: false,
  error: null as string | null,
  newlyCreatedSecret: null as RevealedSecret | null,
  testingWebhookId: null as number | string | null,
};

export const useWebhooksStore = create<WebhooksStore>()((set, get) => ({
  ...webhooksInitial,

  fetchWebhooks: async (options) => {
    if (!options?.silent) set({ isLoading: true });
    try {
      const res = await fetchWebhooks();
      set({ webhooks: res.data?.data || [], error: null });
    } catch (err) {
      set({ error: errorMessage(err, 'Unable to load webhooks.') });
      throw err;
    } finally {
      if (!options?.silent) set({ isLoading: false });
    }
  },

  createWebhook: async (urlOrPayload, events) => {
    const payload =
      typeof urlOrPayload === 'string'
        ? { url: urlOrPayload, subscribedEvents: events ?? [] }
        : urlOrPayload;
    set({ isCreating: true });
    try {
      const res = await createWebhookRequest(payload);
      if (res.data?.secret) {
        set({
          newlyCreatedSecret: { name: payload.url, rawKey: res.data.secret, key: res.data },
        });
      }
      set({ error: null });
      await get().fetchWebhooks({ silent: true }).catch(() => undefined);
    } catch (err) {
      const e = err as {
        response?: { data?: { errors?: { subscribedEvents?: string[] }; message?: string } };
      };
      set({
        error:
          e?.response?.data?.errors?.subscribedEvents?.[0] ||
          errorMessage(err, 'Could not create the webhook.'),
      });
      throw err;
    } finally {
      set({ isCreating: false });
    }
  },

  deleteWebhook: async (webhookId) => {
    try {
      await deleteWebhookRequest(webhookId);
      set((state) => ({
        webhooks: state.webhooks.filter((webhook) => webhook.id !== webhookId),
        error: null,
      }));
      await get().fetchWebhooks({ silent: true }).catch(() => undefined);
    } catch (err) {
      set({ error: errorMessage(err, 'Could not delete the webhook.') });
      throw err;
    }
  },

  sendTestPayload: async (webhookId) => {
    // Just an API call: the result is returned for the caller to
    // toast; the webhooks list is not modified.
    set({ testingWebhookId: webhookId });
    try {
      const res = await testWebhook(webhookId);
      return (res.data ?? {}) as AnyRecord;
    } catch (err) {
      set({ error: errorMessage(err, 'Could not send the test webhook.') });
      throw err;
    } finally {
      set({ testingWebhookId: null });
    }
  },

  clearNewSecret: () => set({ newlyCreatedSecret: null }),
  clearError: () => set({ error: null }),

  resetStore: () => set({ ...webhooksInitial }),
}));

/* ------------------------------------------------------------------ */
/* API logs (page-paginated)                                           */
/* ------------------------------------------------------------------ */

interface ApiLogsStore {
  logs: AnyRecord[];
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  page: number;
  lastPage: number;
  total: number;
  fetchLogs: (page?: number) => Promise<void>;
  loadMore: () => Promise<void>;
  clearError: () => void;
  resetStore: () => void;
}

const apiLogsInitial = {
  logs: [] as AnyRecord[],
  isLoading: true,
  isLoadingMore: false,
  error: null as string | null,
  hasMore: false,
  page: 0,
  lastPage: 1,
  total: 0,
};

export const useApiLogsStore = create<ApiLogsStore>()((set, get) => ({
  ...apiLogsInitial,

  fetchLogs: async (page = 1) => {
    set({ isLoading: true });
    try {
      const res = await fetchApiLogs(page);
      const meta = res.data?.meta ?? {};
      const currentPage = meta.current_page ?? page;
      const lastPage = meta.last_page ?? currentPage;
      set({
        logs: res.data?.data || [],
        page: currentPage,
        lastPage,
        total: meta.total ?? (res.data?.data || []).length,
        hasMore: currentPage < lastPage,
        error: null,
      });
    } catch (err) {
      set({ error: errorMessage(err, 'Unable to load API logs.') });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  loadMore: async () => {
    const { hasMore, isLoadingMore, isLoading, page } = get();
    if (!hasMore || isLoadingMore || isLoading) return;
    set({ isLoadingMore: true });
    try {
      const res = await fetchApiLogs(page + 1);
      const meta = res.data?.meta ?? {};
      const currentPage = meta.current_page ?? page + 1;
      const lastPage = meta.last_page ?? currentPage;
      const incoming: AnyRecord[] = res.data?.data || [];
      set((state) => {
        // Append, de-duplicated by id: a log written between page
        // fetches shifts rows and would otherwise repeat one.
        const seen = new Set(state.logs.map((log) => log.id));
        return {
          logs: [...state.logs, ...incoming.filter((log) => !seen.has(log.id))],
          page: currentPage,
          lastPage,
          total: meta.total ?? state.total,
          hasMore: currentPage < lastPage,
          error: null,
        };
      });
    } catch (err) {
      set({ error: errorMessage(err, 'Unable to load more API logs.') });
      throw err;
    } finally {
      set({ isLoadingMore: false });
    }
  },

  clearError: () => set({ error: null }),

  resetStore: () => set({ ...apiLogsInitial }),
}));
