import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, renderHook } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const apiGet = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
    put: vi.fn(), patch: vi.fn(), delete: vi.fn(),
  },
  showToast: vi.fn(),
}));
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 1, roles: ['user'] }, loading: false }),
}));

// @ts-ignore JS module
import { refundApiError } from '../../services/refundService';
// @ts-ignore JS module
import UserRefundRequestPage from '../UserRefundRequestPage';
// @ts-ignore JS module
import { useRefunds } from '../../hooks/useRefunds';

const err = (status: number, message = 'raw', errors?: Record<string, string[]>) =>
  ({ response: { status, data: { message, errors } } });

const ticketOk = {
  data: {
    data: {
      id: 9, reference: 'TCK-9', event: { title: 'Gala' },
      refund_eligible: true,
      refund_eligibility: { eligible: true, reason: null },
    },
  },
};

describe('PRD 318 refund error handling', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  it('refundApiError: 5xx/network plain, 422 validation shown, 429 friendly', () => {
    expect(refundApiError(err(500, 'SQLSTATE boom'), 'Failed.')).not.toMatch(/SQLSTATE/);
    expect(refundApiError(err(422, 'bad', { reason: ['Reason is required.'] }), 'x')).toBe('Reason is required.');
    expect(refundApiError(err(429, 'raw'), 'x')).toMatch(/too many/i);
    expect(refundApiError(new Error('Network Error'), 'Failed to load.')).toBe('Failed to load.');
  });

  it('request page: load failure shows Retry that refetches', async () => {
    apiGet.mockRejectedValueOnce(err(500, 'SQLSTATE boom')).mockResolvedValue(ticketOk);
    render(
      <MemoryRouter initialEntries={['/my-tickets/9/refund-request']}>
        <Routes><Route path="/my-tickets/:ticketId/refund-request" element={<UserRefundRequestPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Could not load this ticket/)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Request a Refund/)).toBeInTheDocument();
  });

  it('request page: 409 duplicate offers View Existing Request', async () => {
    apiGet.mockImplementation((url: string) => Promise.resolve(
      String(url).includes('eligibility')
        ? { data: { data: { allowed_reasons: ['event_cancelled'], allowed_refund_methods: ['original_payment_method'] } } }
        : ticketOk,
    ));
    apiPost.mockRejectedValue(err(409, 'duplicate'));
    render(
      <MemoryRouter initialEntries={['/my-tickets/9/refund-request']}>
        <Routes><Route path="/my-tickets/:ticketId/refund-request" element={<UserRefundRequestPage />} /></Routes>
      </MemoryRouter>,
    );
    const reason = await screen.findByLabelText(/Refund Reason/i);
    fireEvent.change(reason, { target: { value: 'event_cancelled' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Request Refund' }));
    expect(await screen.findByText(/already requested a refund|already exists/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View Existing Request/i })).toHaveAttribute(
      'href', expect.stringContaining('/my-tickets/9/refund-status'),
    );
  });

  it('admin list: 30s poll failure is silent (no error banner state)', async () => {
    vi.useFakeTimers();
    apiGet.mockResolvedValue({ data: { data: [], meta: { total: 0 } } });
    const { result } = renderHook(() => useRefunds({}));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.error).toBeNull();
    apiGet.mockRejectedValue(err(500, 'SQLSTATE boom'));
    await act(async () => { vi.advanceTimersByTime(30000); await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.error).toBeNull();
  });
});
