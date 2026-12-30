import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
  showToast: vi.fn(),
}));

import PaymentMethodsPage from '../PaymentMethodsPage';

const METHODS = [
  {
    id: 1,
    brand: 'Visa',
    lastFour: '4242',
    gateway: 'paystack',
    isDefault: true,
    chargeable: true,
    isExpired: false,
  },
  {
    id: 2,
    brand: 'Mastercard',
    lastFour: '5555',
    gateway: 'flutterwave',
    isDefault: false,
    chargeable: true,
    isExpired: false,
  },
];

const renderPage = () =>
  render(
    <MemoryRouter>
      <PaymentMethodsPage />
    </MemoryRouter>,
  );

describe('PaymentMethodsPage', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiDelete.mockReset();
  });

  it('lists saved methods with the default marked', async () => {
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    renderPage();
    expect(await screen.findByText(/Visa •••• 4242/)).toBeInTheDocument();
    expect(screen.getByText(/Mastercard •••• 5555/)).toBeInTheDocument();
    expect(screen.getByText('Default')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/user/payment-methods');
  });

  it('sets a method as default and refetches', async () => {
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    apiPost.mockResolvedValue({ data: {} });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Set as default' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/user/payment-methods/2/set-default'),
    );
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  });

  it('shows an honest empty state', async () => {
    apiGet.mockResolvedValue({ data: { data: [] } });
    renderPage();
    expect(await screen.findByText(/No saved payment methods yet/)).toBeInTheDocument();
  });

  it('shows a load error with retry', async () => {
    apiGet.mockRejectedValueOnce({
      response: { data: { message: 'Methods unavailable' } },
    });
    renderPage();
    expect(await screen.findByText('Methods unavailable')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Methods unavailable');
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Visa •••• 4242/)).toBeInTheDocument();
  });
});

describe('PaymentMethodsPage step216 actions', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiDelete.mockReset();
  });

  it('removes a method after inline confirmation and refetches', async () => {
    apiGet.mockResolvedValueOnce({ data: { data: METHODS } })
      .mockResolvedValue({ data: { data: [METHODS[0]] } });
    apiDelete.mockResolvedValue({ data: {} });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Remove Mastercard/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/user/payment-methods/2'));
    await waitFor(() => expect(screen.queryByText(/Mastercard/)).not.toBeInTheDocument());
  });

  it('disables other cards actions while one action is in flight', async () => {
    apiGet.mockResolvedValue({ data: { data: METHODS } });
    let resolvePost: (v: unknown) => void = () => {};
    apiPost.mockReturnValue(new Promise((resolve) => { resolvePost = resolve; }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Set as default' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Remove Visa/ })).toBeDisabled(),
    );
    resolvePost({ data: {} });
  });
});

describe('PaymentMethodsPage slice B regressions', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiDelete.mockReset();
  });

  it('add-card modal closes on Escape and uses checkout save wording', async () => {
    apiGet.mockResolvedValue({ data: { data: [] } });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add New Card' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByText(/Save this method for next time/).length).toBeGreaterThan(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('successful remove stays removed even if the refetch fails', async () => {
    apiGet
      .mockResolvedValueOnce({ data: { data: METHODS } })
      .mockRejectedValueOnce(new Error('refetch down'));
    apiDelete.mockResolvedValue({ data: {} });
    renderPage();
    const removeButtons = await screen.findAllByRole('button', { name: /Remove/ });
    fireEvent.click(removeButtons[1]);
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, remove' }));
    await waitFor(() =>
      expect(apiDelete).toHaveBeenCalledWith('/user/payment-methods/2'),
    );
    await waitFor(() =>
      expect(screen.queryByText(/Mastercard •••• 5555/)).not.toBeInTheDocument(),
    );
    expect(screen.getByText(/Visa •••• 4242/)).toBeInTheDocument();
  });
});
