import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const auth = { login: vi.fn(), sessionExpired: false, setSessionExpired: vi.fn() };
vi.mock('../../context/AuthContext', () => ({ useAuthContext: () => auth }));
vi.mock('../../../../lib/api', () => ({
  showToast: vi.fn(), showToastWithAction: vi.fn(), clearToasts: vi.fn(),
}));
vi.mock('../../../common/components/BrandLogo', () => ({ default: () => <div>logo</div> }));

// @ts-ignore JSX page
import LoginPage from '../LoginPage';

const wrap = () => render(
  <MemoryRouter initialEntries={['/login']}>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="*" element={<div>landed</div>} />
    </Routes>
  </MemoryRouter>,
);

const fillCredentials = () => {
  fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'admin@example.com' } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
};

describe('admin two-factor login challenge', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('428 two_factor_required reveals code field (not captcha) and resubmits with two_factor_code', async () => {
    auth.login
      .mockRejectedValueOnce({ response: { status: 428, data: { two_factor_required: true } } })
      .mockResolvedValueOnce({ user: { roles: [{ name: 'admin' }] } });
    wrap();
    fillCredentials();
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));

    const code = await screen.findByLabelText(/Two-factor code/);
    expect(screen.queryByText(/complete the captcha/i)).not.toBeInTheDocument();
    expect(auth.login.mock.calls[0][4]).toBeUndefined();

    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify code and sign in/ }));

    await waitFor(() => expect(auth.login).toHaveBeenCalledTimes(2));
    expect(auth.login.mock.calls[1][0]).toBe('admin@example.com');
    expect(auth.login.mock.calls[1][4]).toBe('123456');
    expect(await screen.findByText('landed')).toBeInTheDocument();
  });

  it('repeat 428 after a code reports the code was not accepted and clears it', async () => {
    auth.login.mockRejectedValue({ response: { status: 428, data: { two_factor_required: true } } });
    wrap();
    fillCredentials();
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    const code = await screen.findByLabelText(/Two-factor code/);
    fireEvent.change(code, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: /Verify code and sign in/ }));
    expect(await screen.findByText(/code was not accepted/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/Two-factor code/)).toHaveValue('');
  });

  it('bare 428 without two_factor_required still means captcha', async () => {
    auth.login.mockRejectedValue({ response: { status: 428, data: {} } });
    wrap();
    fillCredentials();
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    expect(await screen.findByText(/complete the captcha/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Two-factor code/)).not.toBeInTheDocument();
  });
});
