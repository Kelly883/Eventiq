import React from 'react';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const auth = {
  login: vi.fn(), register: vi.fn(), forgotPassword: vi.fn(), resetPassword: vi.fn(),
  sessionExpired: false, setSessionExpired: vi.fn(),
};
vi.mock('../../context/AuthContext', () => ({ useAuthContext: () => auth }));
vi.mock('../../../../lib/api', () => ({
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
  clearToasts: vi.fn(),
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
    <Routes>
      <Route path="*" element={<>{ui}</>} />
    </Routes>
  </MemoryRouter>,
);

describe('auth upgrade: branding, neutral subcopy, captcha gating, headings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    delete (import.meta.env as Record<string, unknown>).VITE_TURNSTILE_SITE_KEY;
  });

  it('login: EventIQ branding and attendee+organizer subcopy', () => {
    wrap(<LoginPage />, '/login');
    expect(screen.getByRole('button', { name: 'Sign in to EventIQ' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'EventIQ home' })).toBeInTheDocument();
    expect(
      screen.getByText(/find events and manage your tickets, or to host and run your own events/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Sign in to Eventiq/)).not.toBeInTheDocument();
  });

  it('login captcha: dev block only behind import.meta.env.DEV, generic copy otherwise', async () => {
    auth.login.mockRejectedValue({ response: { status: 428, data: {} } });
    wrap(<LoginPage />, '/login');
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'a@b.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), {
      target: { value: 'secret123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Sign in to EventIQ/ }));
    // Vitest runs with DEV=true, so the dev token field is the visible branch.
    expect(await screen.findByLabelText('Dev captcha token')).toBeInTheDocument();
    // The production branch is gated in source and carries generic copy only.
    const src = readFileSync('src/features/auth/pages/LoginPage.jsx', 'utf8');
    expect(src).toContain('import.meta.env.DEV');
    expect(src).toContain('Verification is unavailable right now. Please try again later.');
    const prodBranch = src.slice(src.indexOf('Verification is unavailable') - 400, src.indexOf('Verification is unavailable'));
    expect(prodBranch).not.toContain('TURNSTILE_ENABLED');
  });

  it('register: EventIQ branding and neutral subcopy', () => {
    wrap(<RegisterPage />, '/register');
    expect(screen.getByText('Join EventIQ')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'EventIQ home' })).toBeInTheDocument();
    expect(
      screen.getByText(/Find events and manage your tickets, or host and run your own events/),
    ).toBeInTheDocument();
  });

  it('forgot/reset headings are sentence case', () => {
    const { unmount } = wrap(<ForgotPasswordPage />, '/forgot-password');
    expect(screen.getByRole('heading', { name: 'Forgot password' })).toBeInTheDocument();
    unmount();
    wrap(<ResetPasswordPage />, '/reset-password?token=abc&email=a@b.com');
    expect(screen.getByRole('heading', { name: 'Reset password' })).toBeInTheDocument();
  });
});
