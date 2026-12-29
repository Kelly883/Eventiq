import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../services/fraudApi', () => ({
  fraudApi: {
    listAlerts: vi.fn(),
    getAlert: vi.fn(),
    getStats: vi.fn(),
    reviewAlert: vi.fn(),
  },
  fraudErrorMessage: (err: any, fallback: string) =>
    err?.response?.data?.message || fallback,
}));
vi.mock('../../../../lib/api', () => ({ showToast: vi.fn() }));

import { fraudApi } from '../../services/fraudApi';
import { showToast } from '../../../../lib/api';
// @ts-ignore -- JS module without declarations
import FraudDetectionDashboardPage from '../FraudDetectionDashboardPage';

const api = fraudApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const toast = showToast as unknown as ReturnType<typeof vi.fn>;

const STATS = {
  total_checks: 120,
  pending: 3,
  approved: 90,
  rejected: 10,
  dismissed: 5,
  escalated: 2,
  auto_blocked: 10,
  flagged_rate: 0.25,
  avg_risk_score: 41.5,
  by_risk_level: { low: 80, medium: 20, high: 12, critical: 8 },
  flagged_last_24h: 4,
  blocked_orders: 10,
};

const ALERT = {
  id: 7,
  status: 'pending',
  risk_level: 'critical',
  risk_score: 92,
  factors: [{ code: 'velocity_exceeded', label: 'Velocity exceeded', points: 40 }],
  user: { id: 3, name: 'Amina Bello', email: 'amina@example.com' },
  order: { id: 11, total: 25000, currency: 'NGN', status: 'paid', reference: 'ORD-11' },
  amount: 25000,
  currency: 'NGN',
  gateway: 'paystack',
  transaction_reference: 'TXN-7',
  event_type: 'payment_pattern_suspicious',
  created_at: '2026-12-18T10:00:00Z',
  reviewed_by: null,
  reviewed_at: null,
  review_note: null,
};

const listResult = (data: unknown[], meta = {}) => ({
  data,
  meta: { current_page: 1, last_page: 1, per_page: 15, total: data.length, ...meta },
});

beforeEach(() => {
  vi.clearAllMocks();
  api.listAlerts.mockResolvedValue(listResult([ALERT]));
  api.getStats.mockResolvedValue(STATS);
  api.getAlert.mockResolvedValue(ALERT);
  api.reviewAlert.mockResolvedValue({ ...ALERT, status: 'approved' });
});

describe('FraudDetectionDashboardPage states', () => {
  it('shows a loading skeleton, then stats cards and alert rows', async () => {
    let resolveList: (v: unknown) => void = () => {};
    api.listAlerts.mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    expect(screen.getByLabelText('Loading fraud alerts')).toBeInTheDocument();
    expect(screen.queryByText('No suspicious transactions detected')).not.toBeInTheDocument();

    resolveList(listResult([ALERT]));
    expect(await screen.findByText('Amina Bello')).toBeInTheDocument();
    expect(screen.getByText('Total checks')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();
    expect(screen.getByText('25%')).toBeInTheDocument(); // flagged_rate fraction
    expect(screen.getByText('41.5')).toBeInTheDocument(); // avg risk score
    expect(api.listAlerts).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, per_page: 15 }),
    );
    expect(api.getStats).toHaveBeenCalledTimes(1);
  });

  it('renders a failure as an error with retry — never as "no alerts" — and retry recovers', async () => {
    api.listAlerts
      .mockRejectedValueOnce({ response: { data: { message: 'Server exploded' } } })
      .mockResolvedValue(listResult([ALERT]));
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);

    expect(await screen.findByText('Couldn’t load fraud alerts')).toBeInTheDocument();
    expect(screen.getByText('Server exploded')).toBeInTheDocument();
    expect(screen.queryByText('No suspicious transactions detected')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Amina Bello')).toBeInTheDocument();
  });

  it('renders a genuine empty result as the empty state, distinct from error', async () => {
    api.listAlerts.mockResolvedValue(listResult([]));
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    expect(await screen.findByText('No suspicious transactions detected')).toBeInTheDocument();
    expect(screen.queryByText('Couldn’t load fraud alerts')).not.toBeInTheDocument();
  });

  it('stats failure shows its own retry without hiding the list', async () => {
    api.getStats
      .mockRejectedValueOnce({ response: { data: { message: 'Stats down' } } })
      .mockResolvedValue(STATS);
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    expect(await screen.findByText('Stats down')).toBeInTheDocument();
    expect(await screen.findByText('Amina Bello')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry statistics' }));
    expect(await screen.findByText('Total checks')).toBeInTheDocument();
  });
});

describe('filters and pagination', () => {
  it('status and risk filters refetch from page 1 with canonical params', async () => {
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    await screen.findByText('Amina Bello');

    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'pending' } });
    await waitFor(() =>
      expect(api.listAlerts).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'pending', page: 1 }),
      ),
    );

    fireEvent.change(screen.getByLabelText('Filter by risk level'), {
      target: { value: 'critical' },
    });
    await waitFor(() =>
      expect(api.listAlerts).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'pending', risk_level: 'critical', page: 1 }),
      ),
    );
  });

  it('search is debounced then refetches with the search term', async () => {
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    await screen.findByText('Amina Bello');
    const callsBefore = api.listAlerts.mock.calls.length;

    fireEvent.change(screen.getByLabelText('Search fraud alerts'), {
      target: { value: 'amina' },
    });
    expect(api.listAlerts.mock.calls.length).toBe(callsBefore); // not yet
    await waitFor(
      () =>
        expect(api.listAlerts).toHaveBeenLastCalledWith(
          expect.objectContaining({ search: 'amina', page: 1 }),
        ),
      { timeout: 2000 },
    );
  });

  it('pagination requests the next page', async () => {
    api.listAlerts.mockResolvedValue(
      listResult([ALERT], { current_page: 1, last_page: 3, total: 40 }),
    );
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    await screen.findByText('Amina Bello');
    fireEvent.click(screen.getByLabelText('Next page'));
    await waitFor(() =>
      expect(api.listAlerts).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })),
    );
  });

  it('filtered empty state offers clearing the filters', async () => {
    api.listAlerts.mockResolvedValue(listResult([]));
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    await screen.findByText('No suspicious transactions detected');
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'rejected' } });
    expect(await screen.findByText('No fraud alerts match these filters')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() =>
      expect(api.listAlerts).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: undefined, page: 1 }),
      ),
    );
  });
});

describe('review modal', () => {
  const openModal = async () => {
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    const row = await screen.findByRole('button', { name: /Review fraud alert 7/ });
    fireEvent.click(row);
    const dialog = await screen.findByRole('dialog');
    return { row, dialog };
  };

  it('shows rich detail: user, order, amount, factors, review history, all four actions', async () => {
    const { dialog } = await openModal();
    expect(within(dialog).getByText(/amina@example.com/)).toBeInTheDocument();
    expect(within(dialog).getByText(/ORD-11/)).toBeInTheDocument();
    expect(within(dialog).getAllByText(/25,000/).length).toBeGreaterThan(0);
    expect(within(dialog).getByText(/Velocity exceeded/)).toBeInTheDocument();
    expect(within(dialog).getByText('Not reviewed yet.')).toBeInTheDocument();
    for (const label of ['Allow transaction', 'Keep hold', 'Dismiss alert', 'Escalate']) {
      expect(within(dialog).getByRole('button', { name: label })).toBeEnabled();
    }
    // Outcome labels with plain-English consequences; no bare
    // Approve/Reject (reads as approving the fraud flag itself).
    for (const text of ['Clears the fraud hold', 'Transaction stays blocked', 'Close without approving', 'Mark for further review']) {
      expect(within(dialog).getByText(text)).toBeInTheDocument();
    }
    expect(within(dialog).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    // Mobile width: dialog never exceeds viewport, no horizontal scroll.
    expect(dialog.className).toContain('w-full');
    expect(dialog.className).toContain('min-w-0');
    expect(dialog.className).toContain('overflow-x-hidden');
    expect(dialog.className).toContain('p-4');
    expect(api.getAlert).toHaveBeenCalledWith(7);
  });

  it('a failed review stays open with the error, keeps the note, and does not refetch', async () => {
    api.reviewAlert.mockRejectedValue({ response: { data: { message: 'Already reviewed' } } });
    const { dialog } = await openModal();
    const listCalls = api.listAlerts.mock.calls.length;
    const statsCalls = api.getStats.mock.calls.length;

    fireEvent.change(within(dialog).getByLabelText(/Review note/), {
      target: { value: 'looks legit' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Allow transaction' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Allow transaction' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Already reviewed');
    expect(screen.getByRole('dialog')).toBeInTheDocument(); // still open
    expect(within(dialog).getByLabelText(/Review note/)).toHaveValue('looks legit');
    expect(api.reviewAlert).toHaveBeenCalledWith(7, 'approve', 'looks legit');
    expect(api.listAlerts.mock.calls.length).toBe(listCalls);
    expect(api.getStats.mock.calls.length).toBe(statsCalls);
    expect(toast).not.toHaveBeenCalled();
  });

  it('submitting disables the action buttons', async () => {
    let rejectReview: (e: unknown) => void = () => {};
    api.reviewAlert.mockReturnValue(new Promise((_, reject) => { rejectReview = reject; }));
    const { dialog } = await openModal();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep hold' }));
    // Reject is destructive: confirmation dialog first.
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Keep hold' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Allow transaction' })).toBeDisabled(),
    );
    expect(within(dialog).getByText('Submitting review…')).toBeInTheDocument();
    rejectReview(new Error('nope'));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Allow transaction' })).toBeEnabled();
  });

  it('success closes, refetches list AND stats, toasts, and restores focus to the row', async () => {
    const { row, dialog } = await openModal();
    const listCalls = api.listAlerts.mock.calls.length;
    const statsCalls = api.getStats.mock.calls.length;

    fireEvent.click(within(dialog).getByRole('button', { name: 'Allow transaction' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Allow transaction' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.listAlerts.mock.calls.length).toBe(listCalls + 1);
    expect(api.getStats.mock.calls.length).toBe(statsCalls + 1);
    expect(toast).toHaveBeenCalledWith('Alert reviewed', expect.stringContaining('approved'), 'success');
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it('terminal alerts show the outcome and no actions', async () => {
    const terminal = {
      ...ALERT,
      status: 'approved',
      reviewed_by: { id: 1, name: 'System' },
      reviewed_at: '2026-12-18T11:00:00Z',
      review_note: 'Score above threshold',
    };
    api.listAlerts.mockResolvedValue(listResult([terminal]));
    api.getAlert.mockResolvedValue(terminal);
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Review fraud alert 7/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/outcome is final/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Score above threshold/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Allow transaction' })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/Review note/)).not.toBeInTheDocument();
  });

  it('Esc closes and restores focus to the invoking row; Tab is trapped', async () => {
    const { row, dialog } = await openModal();
    const escalate = within(dialog).getByRole('button', { name: 'Escalate' });
    escalate.focus();
    fireEvent.keyDown(escalate, { key: 'Tab' });
    // Wrapped from the last focusable back to the first (close button).
    expect(document.activeElement).toBe(
      within(dialog).getByLabelText('Close fraud alert review'),
    );

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(row));
  });
});

describe('PRD 202 dashboard additions', () => {
  it('shows flagged-24h and blocked-orders cards, reason filter, realtime toggle, CSV export', async () => {
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    expect(await screen.findByText('Flagged (24h)')).toBeInTheDocument();
    expect(screen.getByText('Blocked orders')).toBeInTheDocument();
    expect(screen.getByLabelText('Real-time updates')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export as CSV' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Filter by reason'), { target: { value: 'velocity_check_failed' } });
    await waitFor(() =>
      expect(api.listAlerts).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'velocity_check_failed', page: 1 })),
    );
  });

  it('bulk approve confirms then reviews each selected alert via the real endpoint', async () => {
    const second = { ...ALERT, id: 8, user: { id: 4, name: 'Bola', email: 'bola@example.com' } };
    api.listAlerts.mockResolvedValue(listResult([ALERT, second]));
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    fireEvent.click(await screen.findByLabelText('Select fraud alert 7 for bulk review'));
    fireEvent.click(screen.getByLabelText('Select fraud alert 8 for bulk review'));
    fireEvent.click(screen.getByRole('button', { name: 'Allow selected' }));
    // Confirmation dialog has the same label; click the dialog's button.
    const confirmButtons = await screen.findAllByRole('button', { name: 'Allow selected' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(api.reviewAlert).toHaveBeenCalledTimes(2));
    expect(api.reviewAlert).toHaveBeenCalledWith(7, 'approve');
    expect(api.reviewAlert).toHaveBeenCalledWith(8, 'approve');
  });

  it('auto_blocked alerts are reviewable so an admin can lift the hold', async () => {
    const blocked = { ...ALERT, status: 'auto_blocked', ip_address: '203.0.113.7', device_fingerprint: 'fp-1', payment_method: 'card', card_country: 'NG' };
    api.listAlerts.mockResolvedValue(listResult([blocked]));
    api.getAlert.mockResolvedValue(blocked);
    render(<MemoryRouter><FraudDetectionDashboardPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Review fraud alert 7/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Allow transaction' })).toBeEnabled();
    expect(within(dialog).getByText('203.0.113.7')).toBeInTheDocument();
    expect(within(dialog).getByText(/card country NG/)).toBeInTheDocument();
  });
});

describe('PRD 258 deep link', () => {
  it('?fraudEventId= opens the review modal for that transaction', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/fraud/dashboard?fraudEventId=7']}>
        <FraudDetectionDashboardPage />
      </MemoryRouter>,
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Amina Bello/)).toBeInTheDocument();
    expect(api.getAlert).toHaveBeenCalledWith('7');
  });

  it('invalid fraudEventId shows a dismissible notice, no modal', async () => {
    api.getAlert.mockRejectedValue({ response: { status: 404, data: { message: 'Fraud alert not found.' } } });
    render(
      <MemoryRouter initialEntries={['/admin/fraud/dashboard?fraudEventId=nope']}>
        <FraudDetectionDashboardPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/could not be found/i)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByText(/could not be found/i)).not.toBeInTheDocument());
  });
});
