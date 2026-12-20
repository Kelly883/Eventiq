import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import PaymentMethodCard from '../PaymentMethodCard';
import PaymentMethodSkeleton from '../PaymentMethodSkeleton';
import GatewayConnectStatusDisplay from '../GatewayConnectStatusDisplay';

const method = { id: 2, brand: 'Mastercard', lastFour: '5555', gateway: 'flutterwave',
  expiryMonth: 12, expiryYear: 2030, isDefault: false, chargeable: true, isExpired: false };

describe('step 188 payment components (Paystack/Flutterwave)', () => {
  it('PaymentMethodCard shows brand/last4/expiry, set-default fires with id', () => {
    const onSetDefault = vi.fn();
    render(<PaymentMethodCard method={method} onSetDefault={onSetDefault} onRemove={vi.fn()} />);
    expect(screen.getByText(/Mastercard •••• 5555/)).toBeInTheDocument();
    expect(screen.getByText(/Expires 12\/2030/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Set as default' }));
    expect(onSetDefault).toHaveBeenCalledWith(2);
  });

  it('default badge shown and no set-default for default method', () => {
    render(<PaymentMethodCard method={{ ...method, isDefault: true }} onSetDefault={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByText('Default')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set as default' })).not.toBeInTheDocument();
  });

  it('remove requires inline confirmation; cancel aborts', () => {
    const onRemove = vi.fn();
    render(<PaymentMethodCard method={method} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole('button', { name: /Remove Mastercard/ }));
    expect(onRemove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onRemove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Remove Mastercard/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }));
    expect(onRemove).toHaveBeenCalledWith(2);
  });

  it('non-chargeable method cannot be set default', () => {
    render(<PaymentMethodCard method={{ ...method, chargeable: false }} onSetDefault={vi.fn()} onRemove={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Set as default' })).toBeDisabled();
    expect(screen.getByText(/Display only/)).toBeInTheDocument();
  });

  it('GatewayConnectStatusDisplay connected: masked subaccount + status', () => {
    render(<GatewayConnectStatusDisplay gatewayName="Paystack" status="enabled" businessName="Acme"
      subaccountCode="ACCT_1234567890" recipientCode="RCP_1" connectedAt="2026-01-01" />);
    expect(screen.getByText('Connected & active')).toBeInTheDocument();
    expect(screen.getByText('ACCT_123…')).toBeInTheDocument();
    expect(screen.queryByText('ACCT_1234567890')).not.toBeInTheDocument();
  });

  it('GatewayConnectStatusDisplay not connected: honest onboarding copy, no fake connect button', () => {
    render(<GatewayConnectStatusDisplay gatewayName="Flutterwave" status="not_connected" />);
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByText(/no self-serve connect flow/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('PaymentMethodSkeleton shimmers with status role', () => {
    render(<PaymentMethodSkeleton count={2} />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getAllByTestId('payment-method-skeleton')).toHaveLength(2);
  });
});
