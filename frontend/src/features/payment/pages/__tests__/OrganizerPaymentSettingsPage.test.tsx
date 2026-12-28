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

import OrganizerPaymentSettingsPage from '../OrganizerPaymentSettingsPage';

const SETTINGS = {
  paystackConnectStatus: 'not_connected',
  flutterwaveConnectStatus: 'enabled',
  flutterwaveBusinessName: 'Ada Events',
  flutterwaveSubaccountId: 'RS_123',
};

const METHOD = {
  id: 7,
  bank_code: '058',
  bank_name: 'GTBank',
  account_name: 'ADA EVENTS',
  account_number_last4: '6789',
  is_default: true,
  verification_status: 'unverified',
  verified_at: null,
  payout_available_at: null,
  cooling_off_until: null,
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <OrganizerPaymentSettingsPage />
    </MemoryRouter>,
  );

// Route GETs by URL so each section can succeed/fail independently.
const mockGets = ({
  settings = SETTINGS,
  methods = [],
}: { settings?: unknown; methods?: unknown } = {}) => {
  apiGet.mockImplementation((url: string) =>
    url.includes('payment-settings')
      ? settings instanceof Error
        ? Promise.reject(settings)
        : Promise.resolve({ data: settings })
      : methods instanceof Error
        ? Promise.reject(methods)
        : Promise.resolve({ data: { data: methods } }),
  );
};

describe('OrganizerPaymentSettingsPage', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPost.mockReset();
    apiDelete.mockReset();
  });

  it('shows last4, verification and cooling-off status (not account_number)', async () => {
    const cooling = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    mockGets({ methods: [{ ...METHOD, cooling_off_until: cooling }] });
    renderPage();
    expect(await screen.findByText(/GTBank · ••••••6789/)).toBeInTheDocument();
    expect(screen.getByText('Not verified')).toBeInTheDocument();
    expect(screen.getByText(/Cooling-off: payouts to this account are paused until/)).toBeInTheDocument();
    expect(screen.getByText(/no self-serve connect flow/)).toBeInTheDocument();
    expect(screen.getAllByText(/support@eventiq\.com/).length).toBeGreaterThan(0);
  });

  it('adds a first bank account without a password prompt', async () => {
    let methods: unknown[] = [];
    apiGet.mockImplementation((url: string) =>
      url.includes('payment-settings')
        ? Promise.resolve({ data: SETTINGS })
        : Promise.resolve({ data: { data: methods } }),
    );
    apiPost.mockImplementation(async () => {
      methods = [{ ...METHOD, verification_status: 'verified' }];
      return { data: methods[0] };
    });
    renderPage();
    await screen.findByText(/No payout bank account configured yet/);
    expect(screen.queryByLabelText(/Current password/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Bank name'), { target: { value: 'GTBank' } });
    fireEvent.change(screen.getByLabelText('Bank code'), { target: { value: '058' } });
    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '0123456789' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add bank account' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods', {
        bank_code: '058',
        bank_name: 'GTBank',
        account_number: '0123456789',
        account_name: null,
        is_default: true,
        gateway: 'paystack',
      }),
    );
    expect(await screen.findByText(/Bank account added\./)).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
  });

  it('requires password re-auth when changing an existing account', async () => {
    mockGets({ methods: [METHOD] });
    apiPost.mockResolvedValue({ data: { ...METHOD, id: 8 } });
    renderPage();
    await screen.findByText(/GTBank · ••••••6789/);
    expect(screen.getByLabelText(/Current password/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Bank code'), { target: { value: '044' } });
    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '9876543210' } });
    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: 'secret-pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add bank account' }));

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/organizer/payout-methods',
        expect.objectContaining({ current_password: 'secret-pw', bank_code: '044' }),
      ),
    );
  });

  it('surfaces backend validation errors (wrong password)', async () => {
    mockGets({ methods: [METHOD] });
    apiPost.mockRejectedValue({
      response: {
        status: 422,
        data: { errors: { current_password: ['Password confirmation is required to change your payout bank account.'] } },
      },
    });
    renderPage();
    await screen.findByText(/GTBank · ••••••6789/);
    fireEvent.change(screen.getByLabelText('Bank code'), { target: { value: '044' } });
    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '9876543210' } });
    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add bank account' }));
    expect(
      await screen.findByText('Password confirmation is required to change your payout bank account.'),
    ).toBeInTheDocument();
  });

  it('verifies and deletes a bank account', async () => {
    let methods: unknown[] = [METHOD];
    apiGet.mockImplementation((url: string) =>
      url.includes('payment-settings')
        ? Promise.resolve({ data: SETTINGS })
        : Promise.resolve({ data: { data: methods } }),
    );
    apiPost.mockImplementation(async () => {
      methods = [{ ...METHOD, verification_status: 'verified' }];
      return { data: methods[0] };
    });
    apiDelete.mockImplementation(async () => {
      methods = [];
      return { data: null };
    });
    renderPage();
    await screen.findByText('Not verified');

    fireEvent.click(screen.getByRole('button', { name: 'Verify account' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods/7/verify', { gateway: 'paystack' }),
    );
    expect(await screen.findByText('Verified')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    // Removal requires password re-authentication (delete-then-add
    // must not bypass the change gate).
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
    expect(await screen.findByText(/Enter your current password to remove/)).toBeInTheDocument();
    expect(apiDelete).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Current password \(required to remove\)/), {
      target: { value: 'secret-pw' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove' }));
    await waitFor(() =>
      expect(apiDelete).toHaveBeenCalledWith('/organizer/payout-methods/7', {
        data: { current_password: 'secret-pw' },
      }));
    expect(await screen.findByText(/No payout bank account configured yet/)).toBeInTheDocument();
  });

  it('shows verification banner and password gate after deleting everything', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('payment-settings')
        ? Promise.resolve({ data: SETTINGS })
        : Promise.resolve({
            data: {
              data: [],
              has_had_payout_method: true,
              verification: {
                verificationStatus: 'unverified',
                payoutEligible: false,
                reasons: ['phone_not_verified', 'bank_not_verified'],
              },
            },
          }),
    );
    renderPage();
    expect(await screen.findByText(/Complete verification to receive payouts/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to verification' }))
      .toHaveAttribute('href', '/organizer/verification');
    // Empty list but ever had a method: add is still a change.
    expect(screen.getByLabelText(/Current password/)).toBeInTheDocument();
    expect(screen.getByText(/adding one now requires your password/)).toBeInTheDocument();
  });

  it('one section failing does not hide the other', async () => {
    mockGets({ settings: new Error('gateway boom'), methods: [METHOD] });
    renderPage();
    // Payout section still renders despite gateway failure.
    expect(await screen.findByText(/GTBank · ••••••6789/)).toBeInTheDocument();
    expect(screen.getByText(/check your connection/)).toBeInTheDocument();
  });

  it('payout section failing does not hide gateway status', async () => {
    mockGets({ methods: new Error('methods boom') });
    renderPage();
    expect(await screen.findByText('Ada Events')).toBeInTheDocument();
    expect(screen.getByText(/check your connection/)).toBeInTheDocument();
  });

  it('shows payout readiness summary and how payouts reach the organizer', async () => {
    mockGets({ methods: [{ ...METHOD, verification_status: 'verified' }] });
    renderPage();
    expect(await screen.findByText('Ready to receive payouts')).toBeInTheDocument();
    expect(screen.getByText(/GTBank — ends 6789/)).toBeInTheDocument();
    expect(screen.getByText('Attendees pay')).toBeInTheDocument();
    expect(screen.getByText('Commission is deducted')).toBeInTheDocument();
    expect(screen.getByText('You receive the net')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View payouts/ })).toHaveAttribute('href', '/organizer/payouts');
  });

  it('bank dropdown fills bank name and code; digit counter tracks account number', async () => {
    mockGets({ methods: [] });
    renderPage();
    await screen.findByText(/No payout bank account configured yet/);
    expect(screen.getByText('No payout account yet')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Choose your bank'), { target: { value: '058' } });
    expect(screen.getByLabelText('Bank name')).toHaveValue('Guaranty Trust Bank (GTBank)');
    expect(screen.getByLabelText('Bank code')).toHaveValue('058');

    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '0123456' } });
    expect(screen.getByText('7/10 digits entered.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '0123456789' } });
    expect(screen.getByText(/10 digits — ready to verify/)).toBeInTheDocument();

    // Gateway choice is a segmented radio, Flutterwave selectable.
    fireEvent.click(screen.getByLabelText(/Flutterwave/));
    expect(screen.getByLabelText(/Flutterwave/)).toBeChecked();
  });
});
