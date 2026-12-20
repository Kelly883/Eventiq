import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = {
  login: vi.fn(), register: vi.fn(), forgotPassword: vi.fn(), resetPassword: vi.fn(),
  sessionExpired: false, setSessionExpired: vi.fn(),
};
vi.mock('../../context/AuthContext', () => ({ useAuthContext: () => auth }));
vi.mock('../../../../lib/api', () => ({ showToast: vi.fn(), clearToasts: vi.fn() }));
vi.mock('../../../common/components/BrandLogo', () => ({ default: () => <div>logo</div> }));

// @ts-ignore JSX page
import LoginPage from '../LoginPage';

describe('PRD 278 auth page', () => {
  beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); });

  it('clears the password field after successful login', async () => {
    auth.login.mockResolvedValue({ user: { id: 1, role: 'attendee' } });
    render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes><Route path="*" element={<LoginPage />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'a@b.com' } });
    const pw = screen.getByLabelText('Password', { exact: true }) as HTMLInputElement;
    fireEvent.change(pw, { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Sign in/ }));
    await waitFor(() => expect(auth.login).toHaveBeenCalled());
    await waitFor(() => expect(pw.value).toBe(''));
  });
});
