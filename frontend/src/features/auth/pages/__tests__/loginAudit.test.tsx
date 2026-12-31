import React from 'react';
import { readFileSync } from 'node:fs';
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

describe('login audit fixes', () => {
  beforeEach(() => { vi.clearAllMocks(); auth.login.mockResolvedValue({ user: { roles: ['attendee'] } }); });

  it('indigo family matching register, 16px inputs, 44px targets, dvh', () => {
    const css = readFileSync('src/features/auth/pages/LoginPage.css', 'utf8');
    expect(css).not.toMatch(/#cc3838|#4ecdc4|coral|teal/i);
    expect(css).toContain('#4f46e5');
    expect(css).toMatch(/\.login-page__input \{[^}]*font-size: 16px/);
    expect(css).toMatch(/\.login-page__input \{[^}]*min-height: 48px/);
    expect(css).toContain('100dvh');
    expect(css).toMatch(/\.login-page__remember \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.login-page__text-link \{[^}]*min-height: 44px/);
  });

  it('trims email before login; blur on empty shows no premature error', async () => {
    wrap();
    const email = screen.getByLabelText(/Email address/);
    fireEvent.blur(email);
    expect(screen.queryByText(/valid email/)).not.toBeInTheDocument();
    fireEvent.change(email, { target: { value: '  Jane@Example.com ' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    await waitFor(() => expect(auth.login).toHaveBeenCalled());
    expect(auth.login.mock.calls[0][0]).toBe('Jane@Example.com');
  });

  it('invalid email gates submit, blur shows error; typing clears stale error', async () => {
    wrap();
    const email = screen.getByLabelText(/Email address/);
    fireEvent.change(email, { target: { value: 'nope' } });
    // Submit is gated off for an invalid email; blur surfaces the error.
    expect(screen.getByRole('button', { name: /Sign in/ })).toBeDisabled();
    fireEvent.blur(email);
    await waitFor(() => expect(screen.getByText(/valid email/)).toBeInTheDocument());
    fireEvent.change(email, { target: { value: 'jane@example.com' } });
    expect(screen.queryByText(/valid email/)).not.toBeInTheDocument();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('401 stays generic anti-enumeration; forgot + create links present', async () => {
    auth.login.mockRejectedValue({ response: { status: 401, data: {} } });
    wrap();
    expect(screen.getByRole('link', { name: /Forgot password/ })).toHaveAttribute('href', '/forgot-password');
    expect(screen.getByRole('link', { name: /Create an account/ })).toHaveAttribute('href', '/register');
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'jane@example.com' } });
    fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    expect(await screen.findByText('Invalid email or password')).toBeInTheDocument();
    expect(screen.queryByText(/not found|no account/i)).not.toBeInTheDocument();
  });

  it('captcha widget explicitly rendered when challenged after script load', () => {
    const src = readFileSync('src/features/auth/pages/LoginPage.jsx', 'utf8');
    expect(src).toContain('turnstile.render');
  });
});
