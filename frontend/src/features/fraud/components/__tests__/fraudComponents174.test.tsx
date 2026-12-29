import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { FraudMetricCard } from '../FraudMetricCard';
import { VelocityMetricsPanel } from '../VelocityMetricsPanel';
import { ActionButtons } from '../ActionButtons';
import { ConfirmationDialog } from '../ConfirmationDialog';
import { FraudFactorsDisplay } from '../FraudFactorsDisplay';
import { FraudTransactionTable } from '../FraudTransactionTable';
import { FilterBar } from '../FilterBar';
import * as barrel from '../index';

describe('step 174 fraud components', () => {
  it('FraudMetricCard value/trend/loading', () => {
    const { rerender } = render(<FraudMetricCard title="Pending" value={12} trend="up" trendPercent={5} />);
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByLabelText(/trend up 5 percent/i)).toBeInTheDocument();
    rerender(<FraudMetricCard title="Pending" value={0} loading />);
    expect(screen.getByRole('status', { name: /loading pending/i })).toBeInTheDocument();
  });
  it('VelocityMetricsPanel snake_case + payment velocity + empty', () => {
    const { rerender } = render(<VelocityMetricsPanel currency="NGN"
      velocityMetrics={{ orders_24h: 9, total_spend_24h: 50000, orders_1h: 3 }}
      paymentMethodVelocity={{ users_on_same_card: 4, total_spend_on_card: 90000 }} />);
    expect(screen.getByText('9')).toBeInTheDocument();
    expect(screen.getByText(/4 users on same card/)).toBeInTheDocument();
    rerender(<VelocityMetricsPanel velocityMetrics={null} />);
    expect(screen.getByText(/no velocity metrics/i)).toBeInTheDocument();
  });
  it('ActionButtons terminal disabled; ConfirmationDialog confirm/cancel/escape', () => {
    const onApprove = vi.fn();
    render(<ActionButtons status="approved" onApprove={onApprove} />);
    expect(screen.getByRole('button', { name: 'Allow transaction' })).toBeDisabled();
    const onConfirm = vi.fn(); const onCancel = vi.fn();
    render(<ConfirmationDialog isOpen title="Keep the fraud hold?" message="Final." confirmText="Keep hold" isDangerous onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Keep hold' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalled();
  });
  it('FraudFactorsDisplay boolean flags + detection method', () => {
    render(<FraudFactorsDisplay fraudFactors={{ velocityCheckFailed: true, duplicateTicketDetected: true }} detectionMethod="rule_based" />);
    expect(screen.getByText('Velocity check failed')).toBeInTheDocument();
    expect(screen.getByText('Duplicate ticket detected')).toBeInTheDocument();
    expect(screen.getByText(/detection: rule based/i)).toBeInTheDocument();
  });
  it('FraudTransactionTable sortable, expandable, skeleton', () => {
    const onSort = vi.fn();
    const alert = { id: 7, status: 'pending', risk_level: 'high', risk_score: 88, amount: 5000, currency: 'NGN',
      user: { id: 1, name: 'Amina', email: 'a@b.com' }, created_at: '2026-12-18T10:00:00Z',
      transaction_reference: 'ref-1', factors: ['velocity_check_failed'], velocity_metrics: { orders_24h: 9 } } as never;
    const { rerender } = render(<FraudTransactionTable alerts={[alert]} page={1} lastPage={1} total={1}
      onPageChange={vi.fn()} onRowClick={vi.fn()} sortBy="created_at" sortOrder="desc" onSort={onSort} />);
    fireEvent.click(screen.getByRole('button', { name: /sort by amount/i }));
    expect(onSort).toHaveBeenCalledWith('amount');
    fireEvent.click(screen.getByRole('button', { name: /show details/i }));
    expect(screen.getByText(/velocity check failed/i)).toBeInTheDocument();
    expect(screen.getByText('9')).toBeInTheDocument();
    rerender(<FraudTransactionTable alerts={[]} page={1} lastPage={1} total={0} onPageChange={vi.fn()} onRowClick={vi.fn()} isLoading />);
    expect(screen.getByRole('status', { name: /loading fraud alerts/i })).toBeInTheDocument();
  });
  it('FilterBar date + gateway emit; barrel exports all eight', () => {
    const onFilterChange = vi.fn();
    render(<FilterBar filters={{}} onFilterChange={onFilterChange} />);
    fireEvent.change(screen.getByLabelText(/payment gateway/i), { target: { value: 'paystack' } });
    expect(onFilterChange).toHaveBeenLastCalledWith(expect.objectContaining({ gateway: 'paystack' }));
    fireEvent.change(screen.getByLabelText(/from date/i), { target: { value: '2026-12-01' } });
    expect(onFilterChange).toHaveBeenLastCalledWith(expect.objectContaining({ start_date: '2026-12-01' }));
    for (const name of ['FraudMetricCard','RiskBadge','FraudFactorsDisplay','VelocityMetricsPanel','FilterBar','FraudTransactionTable','ActionButtons','ConfirmationDialog']) {
      expect((barrel as Record<string, unknown>)[name], name).toBeDefined();
    }
  });
});
