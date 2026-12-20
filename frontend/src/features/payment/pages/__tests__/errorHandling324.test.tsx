import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();
const showToastWithAction = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
  showToast: vi.fn(),
  showToastWithAction: (...args: unknown[]) => showToastWithAction(...args),
}));

import PaymentMethodsPage from '../PaymentMethodsPage';
import OrganizerPaymentSettingsPage from '../OrganizerPaymentSettingsPage';
import { usePaymentMethodsStore, useOrganizerPayoutStore, organizerErrorMessage, paymentErrorMessage } from '../../store/paymentStores';

const METHODS = [
  { id: 1, brand: 'Visa', lastFour: '4242', gateway: 'paystack', isDefault: true, chargeable: true, isExpired: false },
  { id: 2, brand: 'Mastercard', lastFour: '5555', gateway: 'flutterwave', isDefault: false, chargeable: true, isExpired: false },
];
const httpError = (status: number) => ({ response: { status, data: { message: 'raw server text' } }, message: `Request failed with status code ${status}` });

describe('step 324 payment error handling', () => {
  beforeEach(() => {
    apiGet.mockReset(); apiPost.mockReset(); apiDelete.mockReset(); showToastWithAction.mockReset();
    usePaymentMethodsStore.getState().resetStore();
    useOrganizerPayoutStore.getState().resetStore();
  });

  it('network failure on initial load shows full error with Retry, no jargon; retry loads', async () => {
    apiGet.mockRejectedValueOnce(new Error('Network Error'));
    render(<MemoryRouter><PaymentMethodsPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent(/check your connection/);
    expect(screen.queryByText(/Network Error/)).not.toBeInTheDocument();
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/4242/)).toBeInTheDocument();
  });

  it('500 on load suggests contacting support and hides raw text', async () => {
    apiGet.mockRejectedValue(httpError(500));
    render(<MemoryRouter><PaymentMethodsPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Something went wrong.*contact support/);
    expect(screen.queryByText(/raw server text/)).not.toBeInTheDocument();
  });

  it('failed remove keeps the card and offers retry; failed set-default leaves UI unchanged', async () => {
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    render(<MemoryRouter><PaymentMethodsPage /></MemoryRouter>);
    expect(await screen.findByText(/5555/)).toBeInTheDocument();

    apiPost.mockRejectedValue(new Error('Network Error'));
    fireEvent.click(screen.getByRole('button', { name: /set as default/i }));
    await vi.waitFor(() => expect(showToastWithAction).toHaveBeenCalledWith(
      'Could not set as default. Please try again.', '', 'error', 'Retry', expect.any(Function)));
    expect(usePaymentMethodsStore.getState().methods[1].isDefault).toBe(false);

    apiDelete.mockRejectedValue(new Error('Network Error'));
    const removeButtons = screen.getAllByRole('button', { name: /^remove /i });
    fireEvent.click(removeButtons[1]);
    fireEvent.click(await screen.findByRole('button', { name: /yes, remove/i }));
    await vi.waitFor(() => expect(showToastWithAction).toHaveBeenCalledWith(
      'Could not remove this payment method. Please try again.', '', 'error', 'Retry', expect.any(Function)));
    expect(screen.getByText(/5555/)).toBeInTheDocument();
  });

  it('organizer page: load failure shows Retry; 403 shows Access Denied with go-back', async () => {
    apiGet.mockRejectedValue(httpError(403));
    render(<MemoryRouter><OrganizerPaymentSettingsPage /></MemoryRouter>);
    const alerts = await screen.findAllByRole('alert');
    expect(alerts[0]).toHaveTextContent('Access Denied - Only organizers can configure payments.');
    expect(screen.getAllByRole('link', { name: 'Go back' })[0]).toHaveAttribute('href', '/organizer/settings');
    expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThan(0);
  });

  it('gateway-action 5xx says payment service unavailable; validation copy passes through', () => {
    expect(organizerErrorMessage(httpError(503), 'fallback')).toMatch(/Payment service temporarily unavailable/);
    expect(organizerErrorMessage(
      { response: { status: 422, data: { errors: { account_number: ['Account could not be verified.'] } } } },
      'fallback',
    )).toBe('Account could not be verified.');
    expect(paymentErrorMessage(httpError(401), 'fallback')).toMatch(/Session expired/);
  });
});
