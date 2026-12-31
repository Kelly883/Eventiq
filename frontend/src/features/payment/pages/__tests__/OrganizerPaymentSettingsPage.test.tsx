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

  it('adds a first bank account; password prompt is for the name check only', async () => {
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
    // Password field is shown (name-check gate, audit #10/#11) but
    // the first add itself does not send/require it.
    expect(screen.getByLabelText(/Current password \(required to check the account name\)/)).toBeInTheDocument();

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

    // Legacy account with no stored gateway: Verify stays disabled
    // until an explicit per-method gateway is chosen — it must not
    // borrow the add-form selector (which defaults to Paystack).
    expect(screen.getByRole('button', { name: 'Verify account' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Verify account ending 6789 with gateway/), {
      target: { value: 'flutterwave' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Verify account' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods/7/verify', { gateway: 'flutterwave' }),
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

  it('verifies with the stored gateway, not the add-form selector', async () => {
    let methods: unknown[] = [{ ...METHOD, gateway: 'flutterwave' }];
    apiGet.mockImplementation((url: string) =>
      url.includes('payment-settings')
        ? Promise.resolve({ data: SETTINGS })
        : Promise.resolve({ data: { data: methods } }),
    );
    apiPost.mockImplementation(async () => {
      methods = [{ ...METHOD, gateway: 'flutterwave', verification_status: 'verified' }];
      return { data: methods[0] };
    });
    renderPage();
    // Stored gateway is shown on the card; no per-method selector.
    expect(
      await screen.findByText((content, el) => content.includes('via Flutterwave') && el?.tagName === 'DIV'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/with gateway/)).not.toBeInTheDocument();

    // Add-form selector still defaults to Paystack — Verify must
    // send the stored Flutterwave instead.
    fireEvent.click(screen.getByRole('button', { name: 'Verify account' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods/7/verify', { gateway: 'flutterwave' }),
    );
    expect(await screen.findByText('Verified')).toBeInTheDocument();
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
    expect(screen.getByText(/10 digits — checking the account name with Paystack/)).toBeInTheDocument();

    // Gateway choice is a segmented radio, Flutterwave selectable.
    fireEvent.click(screen.getByLabelText(/Flutterwave/));
    expect(screen.getByLabelText(/Flutterwave/)).toBeChecked();
  });

  it('auto-resolves the masked account name after password + debounce', async () => {
    // Audit 2026-12-30 #10/#11: password required even for the
    // first account; backend returns masked initials only.
    mockGets({ methods: [] });
    apiPost.mockResolvedValue({
      data: { account_name: 'A. B.', account_name_masked: true, verified: true },
    });
    renderPage();
    await screen.findByText(/No payout bank account configured yet/);

    fireEvent.change(screen.getByLabelText('Choose your bank'), { target: { value: '058' } });
    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '0123456789' } });

    // No password yet: no gateway lookup at all.
    expect(
      await screen.findByText(/Enter your current password below and we will check the account name/),
    ).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: 'secret-pw' } });

    await waitFor(
      () =>
        expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods/resolve-account', {
          gateway: 'paystack',
          bank_code: '058',
          account_number: '0123456789',
          current_password: 'secret-pw',
        }),
      { timeout: 3000 },
    );
    expect(await screen.findByText(/holder initials: A\. B\./)).toBeInTheDocument();
    // Masked name is confirmation only, never filled/submitted.
    expect(screen.getByLabelText('Account name')).toHaveValue('');

    // Switching gateway re-checks via that gateway.
    fireEvent.click(screen.getByLabelText(/Flutterwave/));
    await waitFor(
      () =>
        expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods/resolve-account', {
          gateway: 'flutterwave',
          bank_code: '058',
          account_number: '0123456789',
          current_password: 'secret-pw',
        }),
      { timeout: 3000 },
    );
  });

  it('shows the resolve error and still allows typing the name manually', async () => {
    mockGets({ methods: [] });
    apiPost.mockRejectedValue({
      response: {
        status: 422,
        data: {
          errors: {
            account_number: ['We could not find an account with those details. Check the account number, bank and gateway.'],
          },
        },
      },
    });
    renderPage();
    await screen.findByText(/No payout bank account configured yet/);

    fireEvent.change(screen.getByLabelText('Choose your bank'), { target: { value: '058' } });
    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '0123456789' } });
    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: 'secret-pw' } });

    expect(
      await screen.findByText(/We could not find an account with those details/, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Typed Name' } });
    expect(screen.getByLabelText('Account name')).toHaveValue('Typed Name');
  });

  it('waits for the current password before auto-resolving a changed account', async () => {
    mockGets({ methods: [METHOD] });
    apiPost.mockResolvedValue({ data: { account_name: 'N. A.', account_name_masked: true, verified: true } });
    renderPage();
    await screen.findByText(/GTBank · ••••••6789/);

    fireEvent.change(screen.getByLabelText('Choose your bank'), { target: { value: '044' } });
    fireEvent.change(screen.getByLabelText(/Account number/), { target: { value: '9876543210' } });
    expect(
      await screen.findByText(/Enter your current password below and we will check the account name/),
    ).toBeInTheDocument();
    // Give the debounce window time to pass: still no lookup.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(apiPost).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Current password/), { target: { value: 'secret-pw' } });
    await waitFor(
      () =>
        expect(apiPost).toHaveBeenCalledWith('/organizer/payout-methods/resolve-account', {
          gateway: 'paystack',
          bank_code: '044',
          account_number: '9876543210',
          current_password: 'secret-pw',
        }),
      { timeout: 3000 },
    );
    expect(await screen.findByText(/holder initials: N\. A\./)).toBeInTheDocument();
  });
});
