import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPatch = vi.fn();
const apiPost = vi.fn();
const apiDelete = vi.fn();
const showToast = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
    post: (...args: unknown[]) => apiPost(...args),
    delete: (...args: unknown[]) => apiDelete(...args),
  },
  showToast: (...args: unknown[]) => showToast(...args),
}));

const logout = vi.fn(async () => {});
const refreshAuth = vi.fn(async () => {});
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { name: 'Ada' }, logout, refreshAuth }),
}));

import AccountSettingsPage from '../pages/AccountSettingsPage';

const PROFILE = {
  id: 7,
  name: 'Ada Attendee',
  email: 'ada@example.com',
  phone: '+2348000000000',
  avatar_url: null,
  email_verified_at: '2026-01-01T00:00:00Z',
  created_at: '2025-06-01T00:00:00Z',
  roles: ['attendee'],
};

const SESSIONS = [
  {
    id: 1,
    device_name: 'This Browser',
    ip_address: '127.0.0.1',
    user_agent: 'TestAgent',
    last_used_at: '2026-12-18T10:00:00Z',
    created_at: '2026-12-01T10:00:00Z',
    is_current: true,
  },
  {
    id: 2,
    device_name: 'Old Phone',
    ip_address: '10.0.0.2',
    user_agent: 'PhoneAgent',
    last_used_at: '2026-12-10T10:00:00Z',
    created_at: '2026-11-01T10:00:00Z',
    is_current: false,
  },
];

function mockHappyApi() {
  apiGet.mockImplementation((url: string) => {
    if (url === '/users/me/profile') return Promise.resolve({ data: { data: PROFILE } });
    if (url === '/users/me/sessions') return Promise.resolve({ data: { data: SESSIONS } });
    if (url === '/users/me/orders')
      return Promise.resolve({
        data: {
          data: [
            {
              id: 99,
              reference: 'ORD-99',
              status: 'paid',
              total: '5000.00',
              currency: 'NGN',
              created_at: '2026-12-01T00:00:00Z',
              event: { id: 3, title: 'Lagos Live' },
            },
          ],
          meta: { current_page: 1, last_page: 1, total: 1 },
        },
      });
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

const renderPage = (path = '/settings/account') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings/account" element={<AccountSettingsPage />} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>
    </MemoryRouter>,
  );

describe('AccountSettingsPage', () => {
  beforeEach(() => {
    [apiGet, apiPatch, apiPost, apiDelete, showToast, logout, refreshAuth].forEach((fn) =>
      fn.mockReset(),
    );
    logout.mockResolvedValue(undefined);
    refreshAuth.mockResolvedValue(undefined);
    mockHappyApi();
  });

  it('loads profile, sessions (current marked) and orders', async () => {
    renderPage();
    expect(await screen.findByDisplayValue('Ada Attendee')).toBeInTheDocument();
    expect(screen.getByText('ada@example.com')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText('Danger zone')).toBeInTheDocument();
    expect(await screen.findByText('This Browser')).toBeInTheDocument();
    expect(screen.getByText('This device')).toBeInTheDocument();
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByText(/NGN 5000.00/)).toBeInTheDocument();
  });

  it('saves profile name/phone via PATCH and confirms', async () => {
    apiPatch.mockResolvedValue({
      data: { data: { ...PROFILE, name: 'Ada New', phone: '+2348111111111' } },
    });
    renderPage();
    const nameInput = await screen.findByLabelText('Name');
    fireEvent.change(nameInput, { target: { value: 'Ada New' } });
    fireEvent.change(screen.getByLabelText(/Phone/), { target: { value: '+2348111111111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/users/me/profile', {
        name: 'Ada New',
        phone: '+2348111111111',
      }),
    );
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
  });

  it('maps 422 errors onto profile fields', async () => {
    apiPatch.mockRejectedValue({
      response: {
        status: 422,
        data: { message: 'Invalid', errors: { phone: ['The phone format is invalid.'] } },
      },
    });
    renderPage();
    const nameInput = await screen.findByLabelText('Name');
    fireEvent.change(nameInput, { target: { value: 'Ada Changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('The phone format is invalid.')).toBeInTheDocument();
  });

  it('requests email change with password and explains verification', async () => {
    apiPost.mockResolvedValue({ data: { message: 'sent' } });
    renderPage();
    await screen.findByLabelText('Name');
    fireEvent.change(screen.getByLabelText('New email address'), {
      target: { value: 'new@example.com' },
    });
    fireEvent.change(screen.getByLabelText(/Current password \(to confirm/), {
      target: { value: 'secret-pass' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send verification link' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/users/me/email/change', {
        email: 'new@example.com',
        password: 'secret-pass',
      }),
    );
    expect(await screen.findByText(/verification link to new@example.com/)).toBeInTheDocument();
  });

  it('verifies an email-change token landing on the account page', async () => {
    apiPost.mockResolvedValue({ data: { message: 'verified' } });
    renderPage('/settings/account?token=tok-123');
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/users/me/email/verify', { token: 'tok-123' }),
    );
    expect(
      await screen.findByText('Your email address has been verified and updated.'),
    ).toBeInTheDocument();
  });

  it('changes password, rejecting a mismatched confirmation client-side', async () => {
    apiPost.mockResolvedValue({ data: { message: 'ok' } });
    renderPage();
    await screen.findByLabelText('Name');
    fireEvent.change(screen.getByLabelText('Current password', { exact: true }), {
      target: { value: 'old-pass-1' },
    });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-pass-123' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'different-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(
      await screen.findByText('The password confirmation does not match.'),
    ).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalledWith('/users/me/password', expect.anything());

    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'new-pass-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/users/me/password', {
        current_password: 'old-pass-1',
        password: 'new-pass-123',
        password_confirmation: 'new-pass-123',
      }),
    );
    expect(await screen.findByText('Password changed.')).toBeInTheDocument();
  });

  it('revokes a non-current session after inline confirmation', async () => {
    apiDelete.mockResolvedValue({ data: {} });
    renderPage();
    expect(await screen.findByText('Old Phone')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/users/me/sessions/2'));
    await waitFor(() => expect(screen.queryByText('Old Phone')).not.toBeInTheDocument());
    expect(screen.getByText('This Browser')).toBeInTheDocument();
  });

  it('deletes the account only with password, typed confirmation and acknowledgement', async () => {
    apiDelete.mockResolvedValue({ data: {} });
    renderPage();
    await screen.findByLabelText('Name');
    // Disabled until password + typed DELETE + acknowledgement.
    expect(screen.getByRole('button', { name: 'Delete my account' })).toBeDisabled();
    expect(apiDelete).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Current password (to delete account)'), {
      target: { value: 'secret-pass' },
    });
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), {
      target: { value: 'DELETE' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() =>
      expect(apiDelete).toHaveBeenCalledWith('/users/me', { data: { password: 'secret-pass' } }),
    );
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('shows a load error with retry instead of an empty profile', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url === '/users/me/profile')
        return Promise.reject({
          response: { status: 500, data: { message: 'Profile unavailable' } },
        });
      return Promise.resolve({ data: { data: [] } });
    });
    renderPage();
    expect(await screen.findByText('Something went wrong. Please try again.')).toBeInTheDocument();
    mockHappyApi();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByDisplayValue('Ada Attendee')).toBeInTheDocument();
  });
  it('Save profile is disabled until dirty, with an unsaved-changes indicator', async () => {
    renderPage();
    const nameInput = await screen.findByLabelText('Name');
    const save = screen.getByRole('button', { name: 'Save profile' });
    expect(save).toBeDisabled();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();

    fireEvent.change(nameInput, { target: { value: 'Ada New' } });
    expect(save).not.toBeDisabled();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    // Reverting to the saved value clears the dirty state again.
    fireEvent.change(nameInput, { target: { value: 'Ada Attendee' } });
    expect(save).toBeDisabled();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
  });
});

describe('AccountSettingsPage slice B regressions', () => {
  beforeEach(() => {
    [apiGet, apiPatch, apiPost, apiDelete, showToast, logout, refreshAuth].forEach((fn) =>
      fn.mockReset(),
    );
    logout.mockResolvedValue(undefined);
    refreshAuth.mockResolvedValue(undefined);
  });

  it('legacy email_verified boolean counts as verified (no contradiction)', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url === '/users/me/profile')
        return Promise.resolve({
          data: { data: { ...PROFILE, email_verified_at: null, email_verified: true } },
        });
      return Promise.resolve({ data: { data: [] } });
    });
    renderPage();
    expect(await screen.findByText('Verified')).toBeInTheDocument();
    expect(screen.queryByText('Not verified yet')).not.toBeInTheDocument();
  });

  it('avatar input only accepts backend-supported image types', async () => {
    mockHappyApi();
    renderPage();
    await screen.findByDisplayValue('Ada Attendee');
    expect(screen.getByLabelText('Upload avatar image')).toHaveAttribute(
      'accept',
      'image/jpeg,image/png,image/webp',
    );
  });
});

describe('AccountSettingsPage submit gating + password toggles (slice B)', () => {
  beforeEach(() => {
    [apiGet, apiPatch, apiPost, apiDelete, showToast, logout, refreshAuth].forEach((fn) =>
      fn.mockReset(),
    );
    logout.mockResolvedValue(undefined);
    refreshAuth.mockResolvedValue(undefined);
    mockHappyApi();
  });

  it('email-change and password-change submits start disabled and enable only when valid', async () => {
    renderPage();
    await screen.findByLabelText('Name');
    const sendLink = screen.getByRole('button', { name: 'Send verification link' });
    const changePw = screen.getByRole('button', { name: 'Change password' });
    expect(sendLink).toBeDisabled();
    expect(changePw).toBeDisabled();

    // Invalid new email + password: still disabled. Same-as-current too.
    fireEvent.change(screen.getByLabelText('New email address'), { target: { value: 'bad' } });
    fireEvent.change(screen.getByLabelText(/Current password \(to confirm/), { target: { value: 'secret-pass' } });
    expect(sendLink).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New email address'), { target: { value: 'ADA@example.com' } });
    expect(sendLink).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New email address'), { target: { value: 'new@example.com' } });
    expect(sendLink).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Current password \(to confirm/), { target: { value: '' } });
    expect(sendLink).toBeDisabled();

    // Password change: short new password or mismatch stays disabled.
    fireEvent.change(screen.getByLabelText('Current password', { exact: true }), { target: { value: 'old-pass-1' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'short' } });
    expect(changePw).toBeDisabled();
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-pass-123' } });
    expect(changePw).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'new-pass-123' } });
    expect(changePw).not.toBeDisabled();
  });

  it('profile save is disabled when the name is emptied', async () => {
    renderPage();
    const nameInput = await screen.findByLabelText('Name');
    const save = screen.getByRole('button', { name: 'Save profile' });
    fireEvent.change(nameInput, { target: { value: '' } });
    expect(save).toBeDisabled();
    fireEvent.change(nameInput, { target: { value: 'A' } });
    expect(save).toBeDisabled();
    fireEvent.change(nameInput, { target: { value: 'Ada New' } });
    expect(save).not.toBeDisabled();
  });

  it('every password field has a distinct show/hide toggle and correct autocomplete', async () => {
    renderPage();
    await screen.findByLabelText('Name');
    const fields: Array<[RegExp | string, string, string]> = [
      [/Current password \(to confirm/, 'current password for email change', 'current-password'],
      ['Current password', 'current password', 'current-password'],
      ['New password', 'new password', 'new-password'],
      ['Confirm new password', 'password confirmation', 'new-password'],
      ['Current password (to delete account)', 'current password for account deletion', 'current-password'],
    ];
    for (const [label, toggleLabel, autoComplete] of fields) {
      const input = screen.getByLabelText(label as any, { exact: typeof label === 'string' });
      expect(input).toHaveAttribute('type', 'password');
      expect(input).toHaveAttribute('autocomplete', autoComplete);
      fireEvent.click(screen.getByRole('button', { name: `Show ${toggleLabel}` }));
      expect(input).toHaveAttribute('type', 'text');
      fireEvent.click(screen.getByRole('button', { name: `Hide ${toggleLabel}` }));
      expect(input).toHaveAttribute('type', 'password');
    }
  });
});
