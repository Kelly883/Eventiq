import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import fs from 'node:fs';
import path from 'node:path';

const m = vi.hoisted(() => ({
  apiGet: vi.fn(), apiPost: vi.fn(), apiPatch: vi.fn(),
  showToast: vi.fn(), showToastWithAction: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => m.apiGet(...a),
    post: (...a: unknown[]) => m.apiPost(...a),
    patch: (...a: unknown[]) => m.apiPatch(...a),
    put: vi.fn(), delete: vi.fn(),
  },
  showToast: (...a: unknown[]) => m.showToast(...a),
  showToastWithAction: (...a: unknown[]) => m.showToastWithAction(...a),
}));

// @ts-expect-error plain JSX page
import DeliverySettingsPage from '../features/ticket-delivery/pages/DeliverySettingsPage';
// @ts-expect-error plain JS hook
import { useDeepLinkPayout, withDeepLinkPayout } from '../features/payouts/hooks/useDeepLinkPayout';
// @ts-expect-error plain JS helper
import { showPaymentMethodAddedToast, claimPaymentMethodToast } from '../features/payment/paymentMethodToast';
// @ts-expect-error plain JS util
import { normalizeOrder } from '../features/checkout/utils/checkoutFlow';
import {
  applyAccessibilityPreferences, announceToScreenReader,
  clearUserPreferencesCache,
} from '../lib/userPreferences';

const settings = {
  email_enabled: true, sms_enabled: true, dashboard_enabled: true,
  email_address: 'delivery@example.com', email_verified: false,
  phone_number: '+2348012345678', phone_verified: false,
  sms_verification_available: false,
  primary_method: 'email', backup_method: null, delivery_timing: 'immediate',
  receive_confirmation: true, receive_reminders: true,
  event_cancellations: true, refund_confirmations: true,
  promotional_offers: false, language_preference: 'en',
  account_email: 'account@example.com',
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  clearUserPreferencesCache();
  document.body.innerHTML = '';
});

describe('259 delivery verification UI', () => {
  it('sends email code, confirms, toast + badge flip; phone honest unavailable', async () => {
    m.apiGet.mockResolvedValue({ data: { data: settings } });
    m.apiPost
      .mockResolvedValueOnce({ data: { data: { expires_in_minutes: 15 } } }) // request
      .mockResolvedValueOnce({ data: { data: { ...settings, email_verified: true } } }); // confirm
    render(<MemoryRouter><DeliverySettingsPage /></MemoryRouter>);

    expect(await screen.findByText('Email: Unverified')).toBeInTheDocument();
    expect(screen.getByText(/SMS verification is not available yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send SMS code' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Send verification code' }));
    const codeInput = await screen.findByLabelText('Email verification code');
    expect(m.apiPost).toHaveBeenCalledWith(
      '/users/me/delivery-settings/email-verification',
      { email_address: 'delivery@example.com' });
    expect(m.showToast).toHaveBeenCalledWith(
      'Verification code sent', expect.any(String), 'success');

    fireEvent.change(codeInput, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByText('Email: Verified')).toBeInTheDocument();
    expect(m.apiPost).toHaveBeenLastCalledWith(
      '/users/me/delivery-settings/email-verification/confirm', { code: '123456' });
    expect(m.showToast).toHaveBeenCalledWith(
      'Verified!', expect.any(String), 'success');
  });

  it('offers SMS code flow only when provider configured', async () => {
    m.apiGet.mockResolvedValue({
      data: { data: { ...settings, sms_verification_available: true } },
    });
    m.apiPost.mockResolvedValue({ data: { data: { expires_in_minutes: 15 } } });
    render(<MemoryRouter><DeliverySettingsPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Send SMS code' }));
    expect(await screen.findByLabelText('Phone verification code')).toBeInTheDocument();
    expect(m.apiPost).toHaveBeenCalledWith(
      '/users/me/delivery-settings/phone-verification',
      { phone_number: '+2348012345678' });
  });
});

describe('265 deep-link payout fetch', () => {
  it('fetches by id, prepends when absent from page, 404 surfaces', async () => {
    const fetcher = vi.fn().mockResolvedValue({ id: 'p-9', status: 'pending' });
    const { result } = renderHook(() => useDeepLinkPayout('p-9', fetcher));
    await waitFor(() => expect(result.current.deepLinkPayout?.id).toBe('p-9'));
    expect(fetcher).toHaveBeenCalledWith('p-9');
    expect(withDeepLinkPayout([{ id: 'p-1' }], result.current.deepLinkPayout)
      .map((p: any) => p.id)).toEqual(['p-9', 'p-1']);
    expect(withDeepLinkPayout([{ id: 'p-9' }], result.current.deepLinkPayout))
      .toHaveLength(1);

    const missing = vi.fn().mockRejectedValue({ response: { status: 404 } });
    const second = renderHook(() => useDeepLinkPayout('nope', missing));
    await waitFor(() => expect(second.result.current.deepLinkError).toBe('not-found'));
  });
});

describe('267 compliance nav wiring', () => {
  it('admin layout links audit logs + compliance reports', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../features/admin/components/AdminLayout.jsx'), 'utf8');
    expect(src).toContain("to: '/admin/compliance/audit-logs'");
    expect(src).toContain("to: '/admin/compliance/reports'");
    const app = fs.readFileSync(path.resolve(__dirname, '../App.jsx'), 'utf8');
    expect(app).toContain('path="compliance/audit-logs"');
    expect(app).toContain('path="compliance/reports"');
    expect(app).toContain('requiredRole="admin"');
  });
});

describe('269 translations + screen reader ARIA', () => {
  it('en/he key parity at expanded count', () => {
    const load = (lang: string) => JSON.parse(fs.readFileSync(path.resolve(
      __dirname,
      `../features/accessibility-localization/i18n/locales/${lang}/translation.json`), 'utf8'));
    const flat = (obj: any, prefix = ''): string[] => Object.entries(obj).flatMap(
      ([k, v]: [string, any]) => (v && typeof v === 'object'
        ? flat(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
    const en = flat(load('en')).sort();
    const he = flat(load('he')).sort();
    expect(he).toEqual(en);
    expect(en.length).toBe(134);
    expect(en).toContain('nav.payouts');
    expect(en).toContain('delivery.verifyEmail');
    expect(en).toContain('payment.viewMethods');
  });

  it('screenReaderOptimized injects skip link, live region, landmark labels; off removes', async () => {
    document.body.innerHTML = '<header></header><nav></nav><main id="main-content"></main>';
    act(() => { applyAccessibilityPreferences({ screenReaderOptimized: true }); });
    const skip = document.getElementById('eventiq-skip-to-content');
    expect(skip).not.toBeNull();
    expect(skip?.getAttribute('href')).toBe('#main-content');
    expect(skip?.textContent).toMatch(/Skip to main content/);
    const live = document.getElementById('eventiq-sr-live-region');
    expect(live?.getAttribute('role')).toBe('status');
    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(document.querySelector('main')?.getAttribute('aria-label')).toBe('Main content');
    expect(document.querySelector('nav')?.getAttribute('aria-label')).toBe('Navigation');

    announceToScreenReader('Payment method added');
    await waitFor(() => expect(live?.textContent).toBe('Payment method added'));

    act(() => { applyAccessibilityPreferences({ screenReaderOptimized: false }); });
    expect(document.getElementById('eventiq-skip-to-content')).toBeNull();
    expect(document.getElementById('eventiq-sr-live-region')).toBeNull();
    expect(document.querySelector('main')?.getAttribute('aria-label')).toBeNull();
  });
});

describe('270 payment-method-added toast producer', () => {
  it('toast carries View Payment Methods action to highlighted card', () => {
    const navigate = vi.fn();
    const target = showPaymentMethodAddedToast(navigate, 'pm-1');
    expect(target).toBe('/settings/payment-methods?highlight=pm-1');
    expect(m.showToastWithAction).toHaveBeenCalledWith(
      'Payment method added', expect.any(String), 'success',
      'View Payment Methods', expect.any(Function));
    const onAction = m.showToastWithAction.mock.calls[0][4];
    onAction();
    expect(navigate).toHaveBeenCalledWith('/settings/payment-methods?highlight=pm-1');
  });

  it('claim guard fires once per order/method', () => {
    expect(claimPaymentMethodToast('order-1', 'pm-1')).toBe(true);
    expect(claimPaymentMethodToast('order-1', 'pm-1')).toBe(false);
    expect(claimPaymentMethodToast(null, 'pm-1')).toBe(false);
    expect(claimPaymentMethodToast('order-2', 'pm-2')).toBe(true);
  });

  it('normalizeOrder exposes capture signal only when true', () => {
    const saved = normalizeOrder({
      id: 'o1', status: 'completed',
      payment_method_saved: true, saved_payment_method_id: 'pm-9',
    });
    expect(saved.paymentMethodSaved).toBe(true);
    expect(saved.savedPaymentMethodId).toBe('pm-9');
    const notSaved = normalizeOrder({ id: 'o2', status: 'completed' });
    expect(notSaved.paymentMethodSaved).toBe(false);
    expect(notSaved.savedPaymentMethodId).toBeNull();
  });
});
