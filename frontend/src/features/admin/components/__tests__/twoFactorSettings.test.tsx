import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const svc = vi.hoisted(() => ({
  setupTwoFactor: vi.fn(),
  confirmTwoFactor: vi.fn(),
  disableTwoFactor: vi.fn(),
}));
vi.mock('../../../auth/services/authService', () => ({ authService: svc }));

// @ts-ignore JSX component
import TwoFactorSettings from '../TwoFactorSettings';

describe('admin two-factor settings', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('setup shows secret, confirm shows recovery codes once', async () => {
    svc.setupTwoFactor.mockResolvedValue({
      secret: 'JBSWY3DPEHPK3PXP',
      otpauth_uri: 'otpauth://totp/EventIQ:admin@example.com?secret=JBSWY3DPEHPK3PXP&issuer=EventIQ',
    });
    svc.confirmTwoFactor.mockResolvedValue({ recovery_codes: ['aaaa-1111', 'bbbb-2222'] });
    render(<TwoFactorSettings />);

    fireEvent.change(screen.getByLabelText(/Current password \(to set up/), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Set up two-factor/ }));
    expect(await screen.findByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(svc.setupTwoFactor).toHaveBeenCalledWith('secret123');

    fireEvent.change(screen.getByLabelText(/Confirmation code/), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm and enable/ }));

    expect(await screen.findByText('aaaa-1111')).toBeInTheDocument();
    expect(screen.getByText('bbbb-2222')).toBeInTheDocument();
    expect(svc.confirmTwoFactor).toHaveBeenCalledWith('secret123', '123456');
    // Secret is gone once confirmed.
    expect(screen.queryByText('JBSWY3DPEHPK3PXP')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /saved my recovery codes/ }));
    await waitFor(() => expect(screen.queryByText('aaaa-1111')).not.toBeInTheDocument());
  });

  it('disable sends password + code and confirms', async () => {
    svc.disableTwoFactor.mockResolvedValue({});
    render(<TwoFactorSettings />);

    fireEvent.click(screen.getByRole('button', { name: /^Disable two-factor/ }));
    fireEvent.change(screen.getByLabelText(/Current password \(to disable/), { target: { value: 'secret123' } });
    fireEvent.change(screen.getByLabelText(/Two-factor code \(to disable\)/), { target: { value: '654321' } });
    // Two buttons share the label (toggle + submit); submit is the last.
    const buttons = screen.getAllByRole('button', { name: /^Disable two-factor/ });
    fireEvent.click(buttons[buttons.length - 1]);

    await waitFor(() => expect(svc.disableTwoFactor).toHaveBeenCalledWith('secret123', '654321'));
    expect(await screen.findByText(/has been disabled/)).toBeInTheDocument();
  });

  it('setup failure surfaces an error and keeps disable available', async () => {
    svc.setupTwoFactor.mockRejectedValue({ response: { status: 422, data: { message: 'Two-factor is already enabled.' } } });
    render(<TwoFactorSettings />);
    fireEvent.change(screen.getByLabelText(/Current password \(to set up/), { target: { value: 'secret123' } });
    fireEvent.click(screen.getByRole('button', { name: /Set up two-factor/ }));
    expect(await screen.findByText(/already enabled/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Disable two-factor/ })).toBeInTheDocument();
  });
});

describe('two-factor gating + toggles (slice B)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('one setup password field, gated setup/confirm/disable, show/hide toggle', async () => {
    svc.setupTwoFactor.mockResolvedValue({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/x' });
    render(<TwoFactorSettings />);

    const setupPw = screen.getByLabelText(/Current password \(to set up/);
    expect(screen.getAllByLabelText(/Current password \(to set up/)).toHaveLength(1);
    expect(setupPw).toHaveAttribute('type', 'password');
    expect(setupPw).toHaveAttribute('autocomplete', 'current-password');
    const setupBtn = screen.getByRole('button', { name: /Set up two-factor/ });
    expect(setupBtn).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Show current password for two-factor setup' }));
    expect(setupPw).toHaveAttribute('type', 'text');
    fireEvent.change(setupPw, { target: { value: 'secret123' } });
    expect(setupBtn).not.toBeDisabled();
    fireEvent.click(setupBtn);

    const confirmBtn = await screen.findByRole('button', { name: /Confirm and enable/ });
    expect(confirmBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Confirmation code/), { target: { value: '123456' } });
    expect(confirmBtn).not.toBeDisabled();
  });

  it('disable submit is gated on password + code', () => {
    render(<TwoFactorSettings />);
    fireEvent.click(screen.getByRole('button', { name: /^Disable two-factor/ }));
    const buttons = screen.getAllByRole('button', { name: /^Disable two-factor/ });
    const submit = buttons[buttons.length - 1];
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Current password \(to disable/), { target: { value: 'secret123' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Two-factor code \(to disable\)/), { target: { value: '654321' } });
    expect(submit).not.toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show current password for disabling two-factor' })).toBeInTheDocument();
  });
});
