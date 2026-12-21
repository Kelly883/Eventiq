import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = {
  login: vi.fn(), register: vi.fn(), forgotPassword: vi.fn(), resetPassword: vi.fn(),
  sessionExpired: false, setSessionExpired: vi.fn(),
};
vi.mock('../../context/AuthContext', () => ({ useAuthContext: () => auth }));
vi.mock('../../../../lib/api', () => ({ showToast: vi.fn(), showToastWithAction: vi.fn(), clearToasts: vi.fn(), api: { post: vi.fn().mockResolvedValue({ data: { valid: true } }) } }));
vi.mock('../../../common/components/BrandLogo', () => ({ default: () => <div>logo</div> }));

import { showToast } from '../../../../lib/api';
// @ts-ignore JSX pages
import LoginPage from '../LoginPage';
// @ts-ignore
import RegisterPage from '../RegisterPage';
// @ts-ignore
import ForgotPasswordPage from '../ForgotPasswordPage';
// @ts-ignore
import ResetPasswordPage from '../ResetPasswordPage';

const toast = showToast as unknown as ReturnType<typeof vi.fn>;
const LocationProbe = () => <div data-testid="location">{useLocation().pathname}</div>;
const wrap = (ui: React.ReactNode, entry = '/') => render(
  <MemoryRouter initialEntries={[entry]}>
    <LocationProbe />
    <Routes>
      <Route path="*" element={<>{ui}</>} />
    </Routes>
  </MemoryRouter>,
);

describe('step 190 auth pages', () => {
  beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); });

  it('login: blur email validation, show/hide, 401 inline under password', async () => {
    auth.login.mockRejectedValue({ response: { status: 401, data: { message: 'nope' } } });
    wrap(<LoginPage />, '/login');
    const email = screen.getByLabelText(/Email address/);
    fireEvent.change(email, { target: { value: 'bad' } });
    fireEvent.blur(email);
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument();
    fireEvent.change(email, { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password', { exact: true })).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
    expect(screen.getByLabelText(/Keep me signed in/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Forgot password?' })).toHaveAttribute('href', '/forgot-password');
  });

  it('login: 429 toast with minutes, network error with retry', async () => {
    auth.login.mockRejectedValueOnce({ response: { status: 429, headers: { 'retry-after': '300' }, data: {} } });
    wrap(<LoginPage />, '/login');
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Too many attempts',
      'Too many attempts, try again in 5 minutes.', 'warning'));
    auth.login.mockRejectedValueOnce(new Error('Network Error'));
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('register: strength meter, confirm gated on valid password, terms required, generic success', async () => {
    auth.register.mockResolvedValue({ message: 'If this email is not already registered, an account has been created. You can now sign in.' });
    wrap(<RegisterPage />, '/register');
    expect(screen.queryByLabelText(/Confirm Password/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'j@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'Str0ng!pass' } });
    expect(screen.getByTestId('password-strength-meter')).toHaveTextContent(/Strong/);
    expect(screen.getByLabelText(/Confirm Password/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Confirm Password/), { target: { value: 'Str0ng!pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    expect(await screen.findByText(/accept the Terms/)).toBeInTheDocument();
    expect(auth.register).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/I agree to the/));
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    await waitFor(() => expect(auth.register).toHaveBeenCalled());
  });

  it('register: mismatch + 422 field mapping (no 409 state)', async () => {
    auth.register.mockRejectedValue({ response: { status: 422, data: { errors: { email: ['The email must be valid.'] } } } });
    wrap(<RegisterPage />, '/register');
    fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: 'Jane' } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'j@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/), { target: { value: 'different123' } });
    fireEvent.click(screen.getByLabelText(/I agree to the/));
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    expect(await screen.findByText('Passwords do not match.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Confirm Password/), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
    expect(await screen.findByText('The email must be valid.')).toBeInTheDocument();
    expect(screen.queryByText(/already registered/)).not.toBeInTheDocument();
  });

  it('forgot: generic success state replaces form; 429 inline', async () => {
    auth.forgotPassword.mockResolvedValue({});
    const { unmount } = wrap(<ForgotPasswordPage />, '/forgot-password');
    fireEvent.change(screen.getByLabelText(/Email Address/), { target: { value: 'a@b.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Reset Link' }));
    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    expect(screen.getByText(/spam folder/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to Sign In' })).toBeInTheDocument();
    unmount();
    auth.forgotPassword.mockRejectedValue({ response: { status: 429, data: {} } });
    wrap(<ForgotPasswordPage />, '/forgot-password');
    fireEvent.change(screen.getByLabelText(/Email Address/), { target: { value: 'a@b.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Reset Link' }));
    expect(await screen.findByText('Too many requests. Please try again later.')).toBeInTheDocument();
  });

  it('reset: requirements, strength, invalid token 400, success redirects to login', async () => {
    auth.resetPassword.mockRejectedValueOnce({ response: { status: 400, data: { message: 'This link has expired or is invalid' } } });
    wrap(<ResetPasswordPage />, '/reset-password?token=abc&email=a@b.com');
    expect(screen.getByText('Minimum 8 characters')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('New Password', { exact: true }), { target: { value: 'Str0ng!pass' } });
    expect(screen.getByTestId('password-strength-meter')).toHaveTextContent(/Strong/);
    fireEvent.change(screen.getByLabelText(/Confirm New Password/), { target: { value: 'Str0ng!pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    expect(await screen.findByText('This link has expired or is invalid')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request new link' })).toBeInTheDocument();
    auth.resetPassword.mockResolvedValue({});
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'));
  });

  it('reset: missing token shows request-new-link state', () => {
    wrap(<ResetPasswordPage />, '/reset-password');
    expect(screen.getByText(/invalid or has expired/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request new link' })).toBeInTheDocument();
  });
});
