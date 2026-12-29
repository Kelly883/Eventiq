import React from 'react';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({ showToast: vi.fn(), showToastWithAction: vi.fn() }));
vi.mock('../../services/fraudApi', () => ({
  fraudApi: { listAlerts: vi.fn(), getAlert: vi.fn(), getStats: vi.fn(), reviewAlert: vi.fn() },
  fraudErrorMessage: (err: any, fallback: string) => err?.response?.data?.message || fallback,
}));
vi.mock('../../../../lib/api', () => ({
  showToast: mocks.showToast, showToastWithAction: mocks.showToastWithAction,
}));

import { fraudApi } from '../../services/fraudApi';
// @ts-ignore JSX pages
import FraudDetectionDashboardPage from '../FraudDetectionDashboardPage';
// @ts-ignore JSX pages
import FraudAlertReviewModal from '../FraudAlertReviewModal';

const api = fraudApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const STATS = {
  total_checks: 10, pending: 1, approved: 2, rejected: 1, dismissed: 0, escalated: 0,
  auto_blocked: 1, flagged_rate: 0.1, avg_risk_score: 50,
  by_risk_level: { low: 1, medium: 1, high: 1, critical: 1 },
  flagged_last_24h: 1, blocked_orders: 1,
};
const ALERT = {
  id: 7, status: 'pending', risk_level: 'critical', risk_score: 92, factors: [],
  user: { id: 3, name: 'Amina Bello', email: 'amina@example.com' },
  order: { id: 11, total: 25000, currency: 'NGN', status: 'paid', reference: 'ORD-11' },
  amount: 25000, currency: 'NGN', gateway: 'paystack',
  transaction_reference: 'TXN-7', event_type: 'payment_pattern_suspicious',
  created_at: '2026-12-18T10:00:00Z', reviewed_by: null, reviewed_at: null, review_note: null,
};
const listOk = () => Promise.resolve({
  data: [ALERT], meta: { current_page: 1, last_page: 1, per_page: 15, total: 1 },
});

describe('PRD 302 fraud error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listAlerts.mockImplementation(listOk);
    api.getStats.mockResolvedValue(STATS);
    api.getAlert.mockResolvedValue(ALERT);
    api.reviewAlert.mockResolvedValue({ ...ALERT, status: 'approved' });
  });
  afterEach(() => vi.useRealTimers());

  it('failed filter change keeps loaded transactions, toasts, and reverts the filter', async () => {
    api.listAlerts.mockImplementation((params: any) => (
      params?.status === 'approved'
        ? Promise.reject(new Error('Network Error'))
        : listOk()
    ));
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    expect(await screen.findByText('Amina Bello')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/filter by status/i), { target: { value: 'approved' } });
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/previous|try again/i), 'error'));
    expect(screen.getByText('Amina Bello')).toBeInTheDocument();
    await waitFor(() => expect(
      (screen.getByLabelText(/filter by status/i) as HTMLSelectElement).value).toBe(''));
  });

  it('403 on initial load shows Access Denied with a back link', async () => {
    api.listAlerts.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    api.getStats.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    expect(await screen.findByText(/Access Denied — only admins can view fraud dashboard/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back/i })).toBeInTheDocument();
  });

  it('real-time failure warns and stops polling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    expect(await screen.findByText('Amina Bello')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/real-time updates/i));
    api.listAlerts.mockRejectedValue(new Error('Network Error'));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/Real-time updates paused/i), 'warning'));
    expect((screen.getByLabelText(/real-time updates/i) as HTMLInputElement).checked).toBe(false);
    const calls = api.listAlerts.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(api.listAlerts.mock.calls.length).toBe(calls);
    expect(screen.getByText('Amina Bello')).toBeInTheDocument();
  });

  it('CSV export failure toasts with a retry option', async () => {
    const original = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => { throw new Error('blob failed'); });
    try {
      render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
      expect(await screen.findByText('Amina Bello')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /export as csv/i }));
      await waitFor(() => expect(mocks.showToastWithAction).toHaveBeenCalledWith(
        expect.any(String), expect.stringMatching(/Unable to export/i), 'error', 'Retry', expect.any(Function)));
    } finally {
      URL.createObjectURL = original;
    }
  });

  it('modal 404 shows Transaction not found with a close button', async () => {
    api.getAlert.mockRejectedValue({ response: { status: 404, data: { message: 'Not found' } } });
    const onClose = vi.fn();
    render(<FraudAlertReviewModal alertId={99} initialAlert={null} onClose={onClose} onReview={vi.fn()} />);
    expect(await screen.findByText(/Transaction not found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^close$/i }));
    expect(onClose).toHaveBeenCalled();
  });

  it('modal 403 closes and shows Access Denied toast', async () => {
    api.getAlert.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    const onClose = vi.fn();
    render(<FraudAlertReviewModal alertId={7} initialAlert={null} onClose={onClose} onReview={vi.fn()} />);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/Access Denied/i), 'error');
  });

  it('modal submit failure keeps the modal open for retry', async () => {
    const onReview = vi.fn().mockRejectedValue({ response: { status: 429, data: { message: 'slow down' } } });
    render(<FraudAlertReviewModal alertId={7} initialAlert={ALERT} onClose={vi.fn()} onReview={onReview} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow transaction' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Allow transaction' }));
    await waitFor(() => expect(onReview).toHaveBeenCalled());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
