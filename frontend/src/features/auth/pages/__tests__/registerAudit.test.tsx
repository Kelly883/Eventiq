import React from 'react';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const auth = { register: vi.fn() };
vi.mock('../../context/AuthContext', () => ({ useAuthContext: () => auth }));
vi.mock('../../../../lib/api', () => ({
  showToast: vi.fn(), clearToasts: vi.fn(),
  api: { post: vi.fn() },
}));
vi.mock('../../../common/components/BrandLogo', () => ({ default: () => <div>logo</div> }));

// @ts-ignore JSX page
import RegisterPage from '../RegisterPage';

const LocationProbe = () => {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}|{JSON.stringify(loc.state)}</div>;
};
const wrap = () => render(
  <MemoryRouter initialEntries={['/register']}>
    <Routes>
      <Route path="/register" element={<RegisterPage />} />
      <Route path="*" element={<LocationProbe />} />
    </Routes>
  </MemoryRouter>,
);
const fill = (over: Record<string, string> = {}) => {
  const v = { name: 'Jane Doe', email: 'jane@example.com', password: 'secret123', confirm: 'secret123', ...over };
  fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: v.name } });
  fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: v.email } });
  fireEvent.change(screen.getByLabelText('Password', { exact: true }), { target: { value: v.password } });
  fireEvent.change(screen.getByLabelText(/Confirm Password/), { target: { value: v.confirm } });
};

describe('register audit fixes', () => {
  beforeEach(() => { vi.clearAllMocks(); auth.register.mockResolvedValue({ message: 'generic' }); });

  it('confirm field visible from the start, distinct show/hide labels', () => {
    wrap();
    expect(screen.getByLabelText(/Confirm Password/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show confirm password' })).toBeInTheDocument();
  });

  it('host intent routes post-register login to become-organizer; terms sent', async () => {
    wrap();
    fill();
    fireEvent.click(screen.getByLabelText(/Host events/));
    fireEvent.click(screen.getByLabelText(/I agree/));
    fireEvent.click(screen.getByRole('button', { name: /Create Account/ }));
    await waitFor(() => expect(screen.getByTestId('loc')).toBeInTheDocument());
    expect(auth.register).toHaveBeenCalledWith(
      'jane@example.com', 'secret123', 'Jane Doe', 'secret123',
      expect.objectContaining({ termsAccepted: true }),
    );
    expect(screen.getByTestId('loc').textContent).toContain('/login');
    expect(screen.getByTestId('loc').textContent).toContain('become-organizer');
  });

  it('one-character name and >72 password fail client-side matching backend', async () => {
    wrap();
    fill({ name: 'J', password: 'x'.repeat(73), confirm: 'x'.repeat(73) });
    fireEvent.click(screen.getByLabelText(/I agree/));
    // Invalid name/password: submit gated off; blur surfaces the errors.
    expect(screen.getByRole('button', { name: /Create Account/ })).toBeDisabled();
    fireEvent.blur(screen.getByLabelText(/Full Name/));
    fireEvent.blur(screen.getByLabelText('Password', { exact: true }));
    expect(await screen.findByText(/at least 2 characters/)).toBeInTheDocument();
    expect(screen.getByText(/at most 72 characters/)).toBeInTheDocument();
    expect(auth.register).not.toHaveBeenCalled();
  });

  it('terms link opens new tab so the form is not lost; errors described-by', async () => {
    wrap();
    const terms = screen.getByRole('link', { name: /Terms/ });
    expect(terms).toHaveAttribute('target', '_blank');
    // Empty form: submit gated off. An invalid email + blur wires the
    // described-by error.
    expect(screen.getByRole('button', { name: /Create Account/ })).toBeDisabled();
    const email = screen.getByLabelText(/Email address/);
    fireEvent.change(email, { target: { value: 'bad' } });
    fireEvent.blur(email);
    await waitFor(() => expect(email).toHaveAttribute('aria-invalid', 'true'));
    expect(email.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(email.getAttribute('aria-describedby')!)).toBeTruthy();
  });

  it('indigo branding, 16px inputs, no coral/teal in register CSS', () => {
    const css = readFileSync('src/features/auth/pages/RegisterPage.css', 'utf8');
    expect(css).not.toMatch(/#cc3838|#4ecdc4|coral|teal/i);
    expect(css).toContain('#4f46e5');
    expect(css).toMatch(/font-size:\s*16px/);
  });
});
