import { create } from 'zustand';
import { api } from '../../../lib/api';

/**
 * PRD step 243 — Zustand stores for payment methods and organizer
 * payout/connect status, so the payment pages no longer fetch
 * themselves.
 *
 * Deviations from the PRD text, by design (verified in backend routes,
 * app/Features/Payment/Routes/api.php):
 * - No Stripe / Stripe Connect / Stripe Elements. Gateways are
 *   Paystack + Flutterwave; organizer "connect" status is the
 *   read-only GET /organizer/payment-settings plus payout bank
 *   onboarding (GET|POST /organizer/payout-methods). There is no
 *   connect redirect or return endpoint to wrap.
 * - Saved methods are captured server-side from verified gateway
 *   payments when the buyer consents at checkout. POST
 *   /user/payment-methods exists but a client-created row is never
 *   chargeable (reusable=false), so addMethod() wraps it honestly as
 *   display-only and the page offers no manual add-card form.
 * - Set-default is POST /user/payment-methods/{id}/set-default
 *   (not PATCH).
 * - The payout bank form's validity/submitting state (the PRD's
 *   "Elements form" analog) stays local to OrganizerPaymentSettingsPage:
 *   it holds a bank account number + current password and must not
 *   live in a global store.
 *
 * Actions set error state and rethrow so pages toast exactly as before.
 * A failed remove/set-default leaves the list untouched.
 */

type AnyRecord = Record<string, unknown> & { id?: number | string };

type PaymentApiError = {
  response?: {
    status?: number;
    data?: { errors?: Record<string, string[]>; message?: string };
  };
  code?: string;
  message?: string;
} | null;

const firstValidationError = (err: unknown): string | null => {
  const errors = (err as PaymentApiError)?.response?.data?.errors;
  if (!errors || typeof errors !== 'object') return null;
  return Object.values(errors).flat().filter(Boolean)[0] ?? null;
};

/**
 * PRD 324: plain-language payment errors. Validation copy passes
 * through; 5xx bodies and raw network errors never reach the UI. A
 * status-less server message (legacy shape) is shown as-is.
 */
export const paymentErrorMessage = (err: unknown, fallback: string): string => {
  const e = err as PaymentApiError;
  const status = e?.response?.status;
  const validation = firstValidationError(err);
  if (validation && (status === 400 || status === 422)) return validation;
  if (status === 401) return 'Session expired. Please log in again.';
  if (status === 403) return 'Access Denied. You do not have permission to do that.';
  if (status === 429) return 'Too many requests. Please wait a moment and try again.';
  if (status !== undefined && status >= 500) {
    return 'Something went wrong. Please try again, or contact support if this persists.';
  }
  if (!e?.response) {
    if (e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message ?? '')) {
      return 'Connection timeout. Please check your connection and try again.';
    }
    return 'Could not connect. Please check your connection and try again.';
  }
  return e.response.data?.message || fallback;
};

/** Organizer endpoints: 403 + Laravel validation errors get specific copy. */
export const organizerErrorMessage = (err: unknown, fallback: string): string => {
  const e = err as PaymentApiError;
  const status = e?.response?.status;
  if (status === 403) {
    return 'Your organizer access could not be verified. If this persists, contact support.';
  }
  const validation = firstValidationError(err);
  if (validation) return validation;
  // PRD 324: gateway-action 5xx is a service outage, not raw text.
  if (status !== undefined && status >= 500) {
    return 'Payment service temporarily unavailable. Please try again later.';
  }
  if (status === 401) return 'Session expired. Please log in again.';
  if (status === 429) return 'Too many requests. Please wait a moment and try again.';
  if (!e?.response) {
    if (e?.code === 'ECONNABORTED' || /timeout/i.test(e?.message ?? '')) {
      return 'Connection timeout. Please check your connection and try again.';
    }
    return 'Could not connect. Please check your connection and try again.';
  }
  return e.response.data?.message || fallback;
};

/* ------------------------------------------------------------------ */
/* Saved payment methods                                               */
/* ------------------------------------------------------------------ */

interface PaymentMethodsStore {
  methods: AnyRecord[];
  isLoading: boolean;
  error: string | null;
  /** Method id with a set-default/remove action in flight. */
  busyId: number | string | null;
  defaultMethodId: number | string | null;
  fetchList: () => Promise<void>;
  /** Display-only manual add (never chargeable; see header). */
  addMethod: (payload: AnyRecord) => Promise<AnyRecord>;
  removeMethod: (id: number | string) => Promise<void>;
  setDefaultMethod: (id: number | string) => Promise<void>;
  resetStore: () => void;
}

const paymentMethodsInitial = {
  methods: [] as AnyRecord[],
  isLoading: true,
  error: null as string | null,
  busyId: null as number | string | null,
  defaultMethodId: null as number | string | null,
};

// Stale-response guard: a slow earlier fetch (e.g. retry) must not
// overwrite the list a later fetch already refreshed after an action.
let fetchSeq = 0;

export const usePaymentMethodsStore = create<PaymentMethodsStore>()((set, get) => ({
  ...paymentMethodsInitial,

  fetchList: async () => {
    const seq = ++fetchSeq;
    set({ isLoading: true, error: null });
    try {
      const response = await api.get('/user/payment-methods');
      if (seq !== fetchSeq) return;
      const methods: AnyRecord[] = response.data.data ?? [];
      const defaultMethod = methods.find(
        (method) => method.isDefault === true || method.is_default === true,
      );
      set({ methods, defaultMethodId: defaultMethod?.id ?? null });
    } catch (err) {
      if (seq !== fetchSeq) return;
      set({
        error: paymentErrorMessage(err, 'Something went wrong loading your payment methods.'),
      });
      throw err;
    } finally {
      if (seq === fetchSeq) set({ isLoading: false });
    }
  },

  addMethod: async (payload) => {
    const response = await api.post('/user/payment-methods', payload);
    await get().fetchList();
    return response.data?.data ?? response.data;
  },

  removeMethod: async (id) => {
    set({ busyId: id });
    try {
      await api.delete(`/user/payment-methods/${id}`);
      // The delete succeeded: reflect it locally even if the refetch
      // fails, so success is never reported as a retryable failure
      // (retrying would re-delete an already-removed method).
      set((state) => ({ methods: state.methods.filter((m) => String(m.id) !== String(id)) }));
      await get().fetchList().catch(() => set({ error: null, isLoading: false }));
    } finally {
      set({ busyId: null });
    }
  },

  setDefaultMethod: async (id) => {
    set({ busyId: id });
    try {
      await api.post(`/user/payment-methods/${id}/set-default`);
      set((state) => ({
        defaultMethodId: id,
        methods: state.methods.map((m) => ({ ...m, isDefault: String(m.id) === String(id) })),
      }));
      await get().fetchList().catch(() => set({ error: null, isLoading: false }));
    } finally {
      set({ busyId: null });
    }
  },

  resetStore: () => {
    fetchSeq += 1;
    set({ ...paymentMethodsInitial });
  },
}));

/* ------------------------------------------------------------------ */
/* Organizer payout methods + gateway connect status                   */
/* ------------------------------------------------------------------ */

export type Gateway = 'paystack' | 'flutterwave';

const GATEWAY_SETTING_KEYS: Record<
  Gateway,
  { status: string; businessName: string; subaccountCode: string; recipientCode: string; connectedAt: string }
> = {
  paystack: {
    status: 'paystackConnectStatus',
    businessName: 'paystackBusinessName',
    subaccountCode: 'paystackSubaccountCode',
    recipientCode: 'paystackRecipientCode',
    connectedAt: 'paystackConnectedAt',
  },
  flutterwave: {
    status: 'flutterwaveConnectStatus',
    businessName: 'flutterwaveBusinessName',
    subaccountCode: 'flutterwaveSubaccountId',
    recipientCode: 'flutterwaveBusinessReference',
    connectedAt: 'flutterwaveConnectedAt',
  },
};

export interface GatewayConnectStatus {
  gateway: Gateway;
  /** 'enabled' | 'pending' | 'not_connected' | backend status string. */
  status: string;
  businessName: string | null;
  /** Masked by the backend; never a full account identifier. */
  subaccountCode: string | null;
  recipientCode: string | null;
  connectedAt: string | null;
}

export function selectGatewayConnectStatus(
  settings: AnyRecord | null,
  gateway: Gateway,
): GatewayConnectStatus {
  const keys = GATEWAY_SETTING_KEYS[gateway];
  const rawStatus = (settings?.[keys.status] as string | undefined) ?? null;
  return {
    gateway,
    status: rawStatus === 'enabled' ? 'enabled' : rawStatus || 'not_connected',
    businessName: (settings?.[keys.businessName] as string | undefined) ?? null,
    subaccountCode: (settings?.[keys.subaccountCode] as string | undefined) ?? null,
    recipientCode: (settings?.[keys.recipientCode] as string | undefined) ?? null,
    connectedAt: (settings?.[keys.connectedAt] as string | undefined) ?? null,
  };
}

interface OrganizerPayoutStore {
  settings: AnyRecord | null;
  settingsLoading: boolean;
  settingsError: string | null;
  settingsErrorStatus: number | null;
  payoutMethods: AnyRecord[];
  // True once the organizer has ever had a payout method: the next
  // add is a password-gated change with cooling-off, even when the
  // list is currently empty (delete-then-add is not a reset).
  hasHadPayoutMethod: boolean;
  // Verification status payload from the payout-methods endpoint
  // (payoutEligible/reasons), for the payout-blocked banner.
  payoutVerification: AnyRecord | null;
  methodsLoading: boolean;
  methodsError: string | null;
  methodsErrorStatus: number | null;
  busyMethodId: number | string | null;
  fetchSettings: () => Promise<void>;
  fetchPayoutMethods: () => Promise<void>;
  addPayoutMethod: (payload: AnyRecord) => Promise<AnyRecord>;
  verifyPayoutMethod: (id: number | string, gateway?: string) => Promise<void>;
  deletePayoutMethod: (id: number | string, currentPassword?: string) => Promise<void>;
  getConnectStatus: (gateway: Gateway) => GatewayConnectStatus;
  resetStore: () => void;
}

const organizerPayoutInitial = {
  settings: null as AnyRecord | null,
  settingsLoading: true,
  settingsError: null as string | null,
  settingsErrorStatus: null as number | null,
  payoutMethods: [] as AnyRecord[],
  hasHadPayoutMethod: false,
  payoutVerification: null as AnyRecord | null,
  methodsLoading: true,
  methodsError: null as string | null,
  methodsErrorStatus: null as number | null,
  busyMethodId: null as number | string | null,
};

export const useOrganizerPayoutStore = create<OrganizerPayoutStore>()((set, get) => ({
  ...organizerPayoutInitial,

  // Gateway status and payout bank accounts load independently: one
  // failing must not hide the other section.
  fetchSettings: async () => {
    set({ settingsLoading: true, settingsError: null, settingsErrorStatus: null });
    try {
      const response = await api.get('/organizer/payment-settings');
      set({ settings: response.data });
    } catch (err) {
      set({
        settingsError: organizerErrorMessage(
          err,
          'Something went wrong loading your gateway status.',
        ),
        settingsErrorStatus: (err as PaymentApiError)?.response?.status ?? null,
      });
      throw err;
    } finally {
      set({ settingsLoading: false });
    }
  },

  fetchPayoutMethods: async () => {
    set({ methodsLoading: true, methodsError: null, methodsErrorStatus: null });
    try {
      const response = await api.get('/organizer/payout-methods');
      set({
        payoutMethods: response.data?.data ?? [],
        hasHadPayoutMethod: Boolean(response.data?.has_had_payout_method),
        payoutVerification: response.data?.verification ?? null,
      });
    } catch (err) {
      set({
        methodsError: organizerErrorMessage(
          err,
          'Something went wrong loading your payout bank account.',
        ),
        methodsErrorStatus: (err as PaymentApiError)?.response?.status ?? null,
      });
      throw err;
    } finally {
      set({ methodsLoading: false });
    }
  },

  addPayoutMethod: async (payload) => {
    const response = await api.post('/organizer/payout-methods', payload);
    await get().fetchPayoutMethods();
    return response.data;
  },

  verifyPayoutMethod: async (id, gateway) => {
    set({ busyMethodId: id });
    try {
      await api.post(`/organizer/payout-methods/${id}/verify`, gateway ? { gateway } : {});
      await get().fetchPayoutMethods();
    } finally {
      set({ busyMethodId: null });
    }
  },

  deletePayoutMethod: async (id, currentPassword) => {
    set({ busyMethodId: id });
    try {
      // Removing a destination requires password re-authentication
      // (same as changing it); sent in the DELETE body.
      await api.delete(`/organizer/payout-methods/${id}`, {
        data: { current_password: currentPassword },
      });
      await get().fetchPayoutMethods();
    } finally {
      set({ busyMethodId: null });
    }
  },

  getConnectStatus: (gateway) => selectGatewayConnectStatus(get().settings, gateway),

  resetStore: () => set({ ...organizerPayoutInitial }),
}));
