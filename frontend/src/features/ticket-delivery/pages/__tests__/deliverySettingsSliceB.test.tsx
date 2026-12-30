import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const updateLocal = vi.fn();
const settings = {
  email_enabled: true,
  sms_enabled: false,
  dashboard_enabled: true,
  email_address: 'ada@example.com',
  account_email: 'ada@example.com',
  email_verified: false,
  phone_number: '',
  phone_verified: false,
  sms_verification_available: false,
  language_preference: 'en',
  delivery_timing: 'immediate',
  receive_confirmation: true,
  receive_reminders: true,
  event_cancellations: true,
  refund_confirmations: true,
  promotional_offers: false,
  primary_method: 'email',
  backup_method: 'sms',
};

vi.mock('../../../../lib/api', () => ({ showToast: vi.fn() }));
vi.mock('../../hooks/useDeliveryPreferences', () => ({
  useDeliveryPreferences: () => ({
    settings,
    loading: false,
    saving: false,
    verifying: null,
    error: '',
    saved: false,
    codeSent: { email: false, phone: false },
    smsUnavailable: false,
    load: vi.fn(),
    updateLocal,
    updatePreferences: vi.fn(async () => settings),
    requestEmailCode: vi.fn(),
    confirmEmailCode: vi.fn(),
    requestPhoneCode: vi.fn(),
    confirmPhoneCode: vi.fn(),
  }),
}));

// @ts-ignore -- JS module without declarations
import DeliverySettingsPage from '../DeliverySettingsPage';

describe('DeliverySettingsPage slice B regressions', () => {
  beforeEach(() => updateLocal.mockReset());

  it('does not link to the token-less /verify-email dead end', () => {
    render(
      <MemoryRouter>
        <DeliverySettingsPage />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link', { name: /verify your account email/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Account settings' })).toHaveAttribute(
      'href',
      '/settings/account',
    );
  });

  it('changing primary to the backup method clears the backup', () => {
    render(
      <MemoryRouter>
        <DeliverySettingsPage />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText('Primary method'), { target: { value: 'sms' } });
    expect(updateLocal).toHaveBeenCalledWith({ primary_method: 'sms', backup_method: null });
  });
});
