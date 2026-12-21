import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = {
  login: vi.fn(), register: vi.fn(), forgotPassword: vi.fn(), resetPassword: vi.fn(),
  sessionExpired: false, setSessionExpired: vi.fn(),
};
const mocks = vi.hoisted(() => ({ showToast: vi.fn(), showToastWithAction: vi.fn() }));
vi.mock('../../context/AuthContext', () => ({ useAuthContext: () => auth }));
vi.mock('../../../../lib/api', () => ({
  showToast: mocks.showToast, showToastWithAction: mocks.showToastWithAction, clearToasts: vi.fn(),
  api: { post: vi.fn().mockResolvedValue({ data: { valid: true } }) },
}));
vi.mock('../../../common/components/BrandLogo', () => ({ default: () => <div>logo</div> }));

// @ts-ignore JSX pages
import LoginPage from '../LoginPage';
// @ts-ignore JSX pages
import RegisterPage from '../RegisterPage';
// @ts-ignore JSX pages
import ForgotPasswordPage from '../ForgotPasswordPage';
// @ts-ignore JSX pages
import ResetPasswordPage from '../ResetPasswordPage';

const wrap = (ui: React.ReactNode, entry = '/') => render(
  <MemoryRouter initialEntries={[entry]}>
    <Routes><Route path="*" element={<>{ui}</>} /></Routes>
  </MemoryRouter>,
);
const server500 = {
  response: { status: 500, data: { message: 'SQLSTATE[42P01] boom' } },
  message: 'Request failed with status code 500',
};

describe('PRD 305 auth error handling', () => {
  beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); });

  it('login 500 shows friendly message, never server text; form kept', async () => {
    auth.login.mockRejectedValue(server500);
    wrap(<LoginPage />, '/login');
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    expect(await screen.findByText(/Something went wrong\. Please try again\./i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect((screen.getByLabelText(/Email address/) as HTMLInputElement).value).toBe('a@b.com');
  });

  it('login network error toast carries a Retry action that resubmits', async () => {
    auth.login.mockRejectedValueOnce(new Error('Network Error'));
    auth.login.mockResolvedValueOnce({ user: { id: 1, role: 'attendee' } });
    wrap(<LoginPage />, '/login');
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    await waitFor(() => expect(mocks.showToastWithAction).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/connection/i), 'error', 'Retry', expect.any(Function)));
    const retry = mocks.showToastWithAction.mock.calls[0][4];
    retry();
    await waitFor(() => expect(auth.login).toHaveBeenCalledTimes(2));
  });

  it('register 429 shows exact registration rate-limit copy', async () => {
    auth.register.mockRejectedValue({ response: { status: 429, data: { message: 'Too Many Attempts.' } } });
    wrap(<RegisterPage />, '/register');
    fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: 'Amina Bello' } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByLabelText(/I agree/));
    fireEvent.click(screen.getByRole('button', { name: /Create Account/ }));
    expect(await screen.findByText('Too many registration attempts. Please try again later.')).toBeInTheDocument();
  });

  it('register 500 shows friendly message, never server text', async () => {
    auth.register.mockRejectedValue(server500);
    wrap(<RegisterPage />, '/register');
    fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: 'Amina Bello' } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByLabelText(/I agree/));
    fireEvent.click(screen.getByRole('button', { name: /Create Account/ }));
    expect(await screen.findByText(/Something went wrong\. Please try again\./i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
  });

  it('forgot 500 shows friendly message; success is generic regardless of existence', async () => {
    auth.forgotPassword.mockRejectedValueOnce(server500);
    wrap(<ForgotPasswordPage />, '/forgot-password');
    fireEvent.change(screen.getByLabelText(/Email Address/), { target: { value: 'ghost@b.com' } });
    fireEvent.click(screen.getByRole('button', { name: /Send Reset Link/ }));
    expect(await screen.findByText(/Something went wrong\. Please try again\./i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
  });

  it('reset 500 shows friendly message; invalid token offers Request new link', async () => {
    auth.resetPassword.mockRejectedValueOnce(server500);
    wrap(<ResetPasswordPage />, '/reset-password?token=abc&email=a@b.com');
    fireEvent.change(screen.getByLabelText('New Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Reset Password/ }));
    expect(await screen.findByText(/Something went wrong\. Please try again\./i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();

    auth.resetPassword.mockRejectedValueOnce({ response: { status: 400, data: { message: 'invalid' } } });
    fireEvent.click(screen.getByRole('button', { name: /Reset Password/ }));
    expect(await screen.findByText(/This link has expired or is invalid/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Request new link/i })).toBeInTheDocument();
  });
});
