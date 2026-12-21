import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * Batch C FAIL-OPEN remediation (steps 202-204, 209-214): fraud
 * table order column/expand, delivery settings four cards, CSV
 * email masking, breakdown chart, offline-only tickets view,
 * Hebrew locale coverage, refund explanation limit.
 */

vi.mock('../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));
const offlineState = vi.hoisted(() => ({ current: {} as any }));
vi.mock('../features/offline/hooks/useOfflineSync', () => ({
  useOfflineSync: () => offlineState.current,
}));

import { api } from '../lib/api';
import { maskEmail } from '../features/admin/utils/csv';
// @ts-ignore plain JSX
import BreakdownChart from '../components/BreakdownChart';
import { FraudTransactionTable } from '../features/fraud/components/FraudTransactionTable';
// @ts-ignore plain JSX
import DeliverySettingsPage from '../features/ticket-delivery/pages/DeliverySettingsPage';
// @ts-ignore plain JSX
import OfflineTicketsPage from '../features/offline/pages/OfflineTicketsPage';
// @ts-ignore plain JS
import { REFUND_EXPLANATION_MAX } from '../features/refunds/hooks/useRefundRequest.js';
import enTranslation from '../features/accessibility-localization/i18n/locales/en/translation.json';
import heTranslation from '../features/accessibility-localization/i18n/locales/he/translation.json';

const mockedApi = api as any;

describe('batch C 202-214', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  });

  it('211: maskEmail masks local part, keeps domain', () => {
    expect(maskEmail('jane.doe@example.com')).toBe('ja***@example.com');
    expect(maskEmail('a@example.com')).toBe('a***@example.com');
    expect(maskEmail('')).toBe('');
    expect(maskEmail(null)).toBe('');
  });

  it('209/210: BreakdownChart renders bars with counts and percentages', () => {
    render(
      <BreakdownChart
        title="Refunds by status"
        entries={[['approved', 3], ['rejected', 1], ['pending', 0]]}
      />,
    );
    expect(screen.getByText('approved')).toBeInTheDocument();
    expect(screen.getByText(/75%/)).toBeInTheDocument();
    expect(screen.queryByText('pending')).not.toBeInTheDocument();
  });

  it('209: refund explanation limit is 500', () => {
    expect(REFUND_EXPLANATION_MAX).toBe(500);
  });

  it('214: Hebrew locale covers every English key', () => {
    const flatten = (obj: any, prefix = ''): string[] =>
      Object.entries(obj).flatMap(([k, v]) =>
        v && typeof v === 'object' ? flatten(v, `${prefix}${k}.`) : [`${prefix}${k}`]);
    expect(flatten(heTranslation).sort()).toEqual(flatten(enTranslation).sort());
  });

  it('202: fraud table shows order ID + buyer email, row click expands', () => {
    const alert: any = {
      id: 7, order_id: 'abcdef123456', user_email: 'buyer@example.com',
      user_name: 'Buyer', amount: 5000, currency: 'NGN', risk_score: 82,
      status: 'pending', created_at: '2026-12-20T10:00:00Z', reference: 'REF-1',
    };
    const onRowClick = vi.fn();
    render(
      <MemoryRouter>
        <FraudTransactionTable
          alerts={[alert]} page={1} lastPage={1} total={1}
          onPageChange={vi.fn()} onRowClick={onRowClick}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/abcdef12/)).toBeInTheDocument();
    expect(screen.getByText('buyer@example.com')).toBeInTheDocument();
    const row = screen.getByText('buyer@example.com').closest('tr')!;
    fireEvent.click(row);
    expect(screen.getByRole('button', { name: /Hide details for fraud alert 7/ })).toHaveAttribute('aria-expanded', 'true');
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('203: delivery settings page renders four cards and saves', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        data: {
          email_enabled: true, sms_enabled: false, dashboard_enabled: true,
          email_address: 'buyer@example.com', email_verified: true,
          phone_number: '', phone_verified: false,
          primary_method: 'email', backup_method: 'dashboard',
          delivery_timing: 'immediate', receive_confirmation: true,
          receive_reminders: true, language_preference: 'en',
          event_cancellations: true, refund_confirmations: true,
          promotional_offers: false,
        },
      },
    });
    mockedApi.patch.mockResolvedValue({ data: { data: {} } });
    render(
      <MemoryRouter>
        <DeliverySettingsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Delivery Methods')).toBeInTheDocument();
    expect(screen.getByText('Delivery Timing')).toBeInTheDocument();
    expect(screen.getByText('Notifications')).toBeInTheDocument();
    expect(screen.getAllByText(/Backup/i).length).toBeGreaterThan(0);
    // Step 230: save sends only changed fields, so edit first.
    fireEvent.click(screen.getByRole('switch', { name: /promotional offers/i }));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(mockedApi.patch).toHaveBeenCalled());
    expect(mockedApi.patch.mock.calls[0][0]).toBe('/users/me/delivery-settings');
    expect(mockedApi.patch.mock.calls[0][1]).toEqual({ promotional_offers: true });
  });

  it('213: offline tickets page does not render cached tickets while online', () => {
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
    offlineState.current = {
      tickets: [{ id: 't1', eventId: 'e1', qrCodeData: 'QR', status: 'valid' }],
      events: [{ id: 'e1', name: 'Lagos Live', startDate: '2026-12-25T18:00:00Z' }],
      tiers: [], lastSyncedAt: new Date().toISOString(),
    };
    render(
      <MemoryRouter>
        <OfflineTicketsPage />
      </MemoryRouter>,
    );
    expect(screen.getByText(/You are online/)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /QR code/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View my tickets/i })).toHaveAttribute('href', '/my-tickets');
  });
});
