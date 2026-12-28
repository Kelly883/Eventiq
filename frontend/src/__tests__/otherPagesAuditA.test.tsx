import React from 'react';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const auth = {
  user: { roles: ['attendee'] }, loading: false,
  forgotPassword: vi.fn(), resetPassword: vi.fn(), checkAdminAccess: () => false,
};
vi.mock('../features/auth/context/AuthContext', () => ({ useAuthContext: () => auth }));
vi.mock('../lib/api', () => ({
  showToast: vi.fn(), api: { post: vi.fn().mockResolvedValue({ data: { valid: true } }) },
}));
vi.mock('../features/common/components/BrandLogo', () => ({ default: () => <div>logo</div> }));
vi.mock('../features/common', () => ({ LoadingSpinner: () => <div>loading</div> }));

// @ts-ignore JSX pages
import ForgotPasswordPage from '../features/auth/pages/ForgotPasswordPage';
// @ts-ignore JSX pages
import ResetPasswordPage from '../features/auth/pages/ResetPasswordPage';
// @ts-ignore JSX guards
import { ProtectedRoute } from '../features/auth/components/RouteGuards';
// @ts-ignore JSX pages
import AboutPage from '../features/static-pages/pages/AboutPage';
// @ts-ignore JSX pages
import ContactPage from '../features/static-pages/pages/ContactPage';
// @ts-ignore JSX pages
import HelpPage from '../features/static-pages/pages/HelpPage';
// @ts-ignore JSX pages
import RefundPolicyPage from '../features/static-pages/pages/RefundPolicyPage';
// @ts-ignore JSX pages
import TermsPage from '../features/static-pages/pages/TermsPage';
// @ts-ignore JSX pages
import TrustSafetyPage from '../features/static-pages/pages/TrustSafetyPage';

const read = (p: string) => readFileSync(p, 'utf8');
const STATIC = ['AboutPage', 'ContactPage', 'HelpPage', 'RefundPolicyPage', 'TermsPage', 'TrustSafetyPage']
  .map((n) => `src/features/static-pages/pages/${n}.jsx`);
const IN_SCOPE = [
  'src/features/auth/pages/ForgotPasswordPage.jsx',
  'src/features/auth/pages/ResetPasswordPage.jsx',
  'src/features/auth/components/RouteGuards.jsx',
  ...STATIC,
];

describe('other-pages audit A', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('forgot/reset match login/register indigo; 16px inputs; 44px targets; focus-visible; dvh', () => {
    const css = read('src/features/auth/pages/AuthPage.css');
    expect(css).not.toMatch(/#cc3838|#b83535|#4ecdc4|coral|teal/i);
    expect(css).toContain('#4f46e5');
    expect(css).toContain('#4338ca');
    expect(css).toMatch(/\.auth-page__input \{[^}]*font-size: 16px/);
    expect(css).toMatch(/\.auth-page__input \{[^}]*min-height: 48px/);
    expect(css).toMatch(/\.auth-page__text-link \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.auth-page__submit \{[^}]*min-height: 48px/);
    expect(css).toContain(':focus-visible');
    expect(css).toContain('100dvh');
    for (const f of IN_SCOPE) expect(read(f), f).not.toMatch(/coral|teal/i);
  });

  it('no emoji icons in scope; SVG used instead', () => {
    for (const f of IN_SCOPE) {
      expect(read(f), f).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
    }
    expect(read(IN_SCOPE[0])).toContain('<svg');
    expect(read(IN_SCOPE[2])).toContain('<svg');
  });

  it('EventIQ casing in static, developer and organizer-profile edit', () => {
    for (const f of STATIC) expect(read(f), f).not.toMatch(/Eventiq(?!@)/);
    const devFiles = readdirSync('src/features/developer/pages')
      .concat(readdirSync('src/features/developer/components').map((f) => `../components/${f}`));
    for (const f of devFiles.filter((f) => f.endsWith('.jsx'))) {
      const path = f.startsWith('../') ? `src/features/developer/${f.slice(3)}` : `src/features/developer/pages/${f}`;
      expect(read(path), path).not.toMatch(/Eventiq(?!@)/);
    }
    expect(read('src/features/organizer-profile/pages/OrganizerProfileEditPage.jsx'))
      .not.toMatch(/Eventiq(?!@)/);
  });

  it('honest static copy: no invented phone/address, no privacy link (no such route)', () => {
    const all = STATIC.map(read).join('\n');
    expect(all).not.toContain('123 Event Street');
    expect(all).not.toContain('+234 1 234 5678');
    expect(all).not.toMatch(/\/privacy/);
    expect(read('src/App.jsx')).not.toMatch(/path="\/privacy"/);
  });

  it('every internal link in scope points at a route that exists in App.jsx', () => {
    const app = read('src/App.jsx');
    const links = new Set<string>();
    for (const f of IN_SCOPE) {
      for (const m of read(f).matchAll(/(?:to=|href=|navigate\()['"](\/[^'"]*)['"]/g)) links.add(m[1]);
    }
    // nested routes declared relative to /admin and /settings parents
    const nested: Record<string, string> = {
      '/admin/settlements/dashboard': 'path="settlements/dashboard"',
      '/settings/permissions': 'path="permissions"',
    };
    expect(links.size).toBeGreaterThan(5);
    for (const link of links) {
      const ok = app.includes(`path="${link}"`) || (nested[link] && app.includes(nested[link]));
      expect(ok, `${link} has no route`).toBe(true);
    }
  });

  it('forgot: invalid submit focuses email, error is described-by, blur-empty is quiet, trims', async () => {
    auth.forgotPassword.mockResolvedValue({});
    render(<MemoryRouter initialEntries={['/forgot-password']}><Routes>
      <Route path="*" element={<ForgotPasswordPage />} /></Routes></MemoryRouter>);
    const email = screen.getByLabelText(/Email Address/);
    fireEvent.blur(email);
    expect(screen.queryByText(/valid email/)).not.toBeInTheDocument();
    fireEvent.change(email, { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Reset Link' }));
    const err = await screen.findByText('Enter a valid email address.');
    expect(email.getAttribute('aria-describedby')).toBe(err.id);
    expect(err.id).not.toBe('');
    expect(document.activeElement).toBe(email);
    fireEvent.change(email, { target: { value: '  a@b.com ' } });
    expect(screen.queryByText(/valid email/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send Reset Link' }));
    expect(await screen.findByText('Check your email')).toBeInTheDocument();
    expect(auth.forgotPassword).toHaveBeenCalledWith('a@b.com');
  });

  it('reset: field errors described-by, distinct show/hide labels, focus first invalid', async () => {
    render(<MemoryRouter initialEntries={['/reset-password?token=t&email=a@b.com']}><Routes>
      <Route path="*" element={<ResetPasswordPage />} /></Routes></MemoryRouter>);
    expect(screen.getByRole('button', { name: 'Show new password' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show confirm password' })).toBeInTheDocument();
    const pw = screen.getByLabelText('New Password', { exact: true });
    fireEvent.change(pw, { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText(/Confirm New Password/), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset Password' }));
    const err = await screen.findByText('Password must be at least 8 characters.');
    expect(pw.getAttribute('aria-describedby')).toBe(err.id);
    expect(document.activeElement).toBe(pw);
  });

  it('check-in denied: h1, 44px links to real routes, no emoji', () => {
    render(<MemoryRouter initialEntries={['/check-in']}><Routes>
      <Route path="*" element={(
        <ProtectedRoute requiredRoles={['venue_staff', 'organizer']}>
          <div>desk</div>
        </ProtectedRoute>
      )} /></Routes></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: /Not Authorized/ })).toBeInTheDocument();
    for (const name of [/Back to Home/, /Go to Dashboard/]) {
      const link = screen.getByRole('link', { name });
      expect(link.className).toContain('min-h-[44px]');
      expect(link.className).toContain('focus-visible:');
    }
  });

  it('static pages render EventIQ and working internal links with 44px targets', () => {
    const pages: Array<[React.ReactNode, string, RegExp, string]> = [
      [<AboutPage key="a" />, 'About EventIQ', /Browse events/, '/events'],
      [<ContactPage key="c" />, 'Contact Us', /Help Center/, '/help'],
      [<HelpPage key="h" />, 'Help Center', /Refund Policy/, '/refund-policy'],
      [<RefundPolicyPage key="r" />, 'Refund Policy', /Contact/, '/contact'],
      [<TermsPage key="t" />, 'Terms of Service', /Refund Policy/, '/refund-policy'],
      [<TrustSafetyPage key="s" />, 'Trust & Safety', /Refund Policy/, '/refund-policy'],
    ];
    for (const [ui, heading, linkName, href] of pages) {
      const { unmount } = render(<MemoryRouter>{ui}</MemoryRouter>);
      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      const link = screen.getByRole('link', { name: linkName });
      expect(link).toHaveAttribute('href', href);
      expect(link.className).toContain('min-h-[44px]');
      expect(document.body.textContent).not.toMatch(/Eventiq(?!@)/);
      unmount();
    }
    render(<MemoryRouter><ContactPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /support@eventiq\.com/ }))
      .toHaveAttribute('href', 'mailto:support@eventiq.com');
  });
});
