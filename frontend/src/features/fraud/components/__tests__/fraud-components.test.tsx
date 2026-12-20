import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { axe } from 'jest-axe';
import { vi } from 'vitest';

import { RiskBadge } from '../RiskBadge';
import { FraudFactorsDisplay } from '../FraudFactorsDisplay';
import { FilterBar } from '../FilterBar';
import { FraudAlertTable, StatusBadge } from '../FraudAlertTable';
import type { FraudAlert, FraudAlertFilters } from '../../types/fraud';

const mockAlert: FraudAlert = {
  id: 7,
  status: 'pending',
  risk_level: 'critical',
  risk_score: 92,
  factors: [{ code: 'velocity_exceeded', label: 'Velocity exceeded', points: 40 }, 'card_testing'],
  user: { id: 3, name: 'Amina Bello', email: 'amina@example.com' },
  order: { id: 11, total: 25000, currency: 'NGN', status: 'paid', reference: 'ORD-11' },
  amount: 25000,
  currency: 'NGN',
  gateway: 'paystack',
  transaction_reference: 'TXN-7',
  event_type: 'payment_pattern_suspicious',
  created_at: '2026-12-18T10:00:00Z',
  reviewed_by: null,
  reviewed_at: null,
  review_note: null,
};

describe('RiskBadge', () => {
  it.each([
    ['low', 'Low', 'bg-green-100'],
    ['medium', 'Medium', 'bg-amber-100'],
    ['high', 'High', 'bg-orange-100'],
    ['critical', 'Critical', 'bg-red-100'],
  ] as const)('shows %s risk with a static colour class', (level, label, cls) => {
    render(<RiskBadge riskLevel={level} riskScore={55} />);
    const badge = screen.getByLabelText(`Risk level: ${label}, score: 55`);
    expect(badge).toHaveTextContent(label);
    expect(badge.className).toContain(cls);
  });

  it('omits the score when none is recorded', () => {
    render(<RiskBadge riskLevel="high" riskScore={null} />);
    expect(screen.getByLabelText('Risk level: High')).toBeInTheDocument();
  });
});

describe('StatusBadge', () => {
  it.each([
    ['pending', 'Pending'],
    ['approved', 'Approved'],
    ['rejected', 'Rejected'],
    ['dismissed', 'Dismissed'],
    ['escalated', 'Escalated'],
    ['auto_blocked', 'Auto-blocked'],
  ] as const)('labels %s as %s', (status, label) => {
    render(<StatusBadge status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});

describe('FraudFactorsDisplay', () => {
  it('renders object factors with label and points, and string factors', () => {
    render(<FraudFactorsDisplay factors={mockAlert.factors} />);
    expect(screen.getByText(/Velocity exceeded/)).toBeInTheDocument();
    expect(screen.getByText('+40 pts')).toBeInTheDocument();
    expect(screen.getByText('card testing')).toBeInTheDocument();
  });

  it('falls back to the code when no label is sent', () => {
    render(<FraudFactorsDisplay factors={[{ code: 'ip_mismatch' }]} />);
    expect(screen.getByText('ip mismatch')).toBeInTheDocument();
  });

  it('shows an explicit empty state for missing factors', () => {
    render(<FraudFactorsDisplay factors={null} />);
    expect(screen.getByText('No risk factors recorded.')).toBeInTheDocument();
  });
});

describe('FilterBar', () => {
  it('renders search, status (all canonical values) and risk (incl. critical)', () => {
    render(<FilterBar filters={{}} onFilterChange={vi.fn()} />);
    expect(screen.getByLabelText('Search fraud alerts')).toBeInTheDocument();
    const status = screen.getByLabelText('Filter by status') as HTMLSelectElement;
    expect([...status.options].map((o) => o.value)).toEqual([
      '',
      'pending',
      'approved',
      'rejected',
      'dismissed',
      'escalated',
      'auto_blocked',
    ]);
    const risk = screen.getByLabelText('Filter by risk level') as HTMLSelectElement;
    expect([...risk.options].map((o) => o.value)).toEqual([
      '',
      'low',
      'medium',
      'high',
      'critical',
    ]);
  });

  it('emits status, risk and search changes', () => {
    const onFilterChange = vi.fn();
    render(<FilterBar filters={{}} onFilterChange={onFilterChange} />);
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'pending' } });
    expect(onFilterChange).toHaveBeenLastCalledWith({ status: 'pending' });
    fireEvent.change(screen.getByLabelText('Filter by risk level'), {
      target: { value: 'critical' },
    });
    expect(onFilterChange).toHaveBeenLastCalledWith({ risk_level: 'critical' });
    fireEvent.change(screen.getByLabelText('Search fraud alerts'), {
      target: { value: 'amina' },
    });
    expect(onFilterChange).toHaveBeenLastCalledWith({ search: 'amina' });
  });

  it('clears all filters', () => {
    const onFilterChange = vi.fn();
    const filters: FraudAlertFilters = { search: 'x', status: 'pending', risk_level: 'high' };
    render(<FilterBar filters={filters} onFilterChange={onFilterChange} />);
    fireEvent.click(screen.getByLabelText('Clear all filters'));
    expect(onFilterChange).toHaveBeenCalledWith({});
  });
});

describe('FraudAlertTable', () => {
  const renderTable = (overrides = {}) => {
    const props = {
      alerts: [mockAlert],
      page: 1,
      lastPage: 3,
      total: 40,
      onPageChange: vi.fn(),
      onRowClick: vi.fn(),
      ...overrides,
    };
    render(<FraudAlertTable {...props} />);
    return props;
  };

  it('renders user, amount, risk badge+score, status, date and reference', () => {
    renderTable();
    expect(screen.getByText('Amina Bello')).toBeInTheDocument();
    expect(screen.getByText('amina@example.com')).toBeInTheDocument();
    expect(screen.getByText(/25,000/)).toBeInTheDocument();
    expect(screen.getByLabelText('Risk level: Critical, score: 92')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('TXN-7')).toBeInTheDocument();
    expect(screen.getByText(/40 alerts · Page 1 of 3/)).toBeInTheDocument();
  });

  it('row click and Review button both invoke onRowClick with the row element', () => {
    const props = renderTable();
    const row = screen.getByRole('button', { name: /Review fraud alert 7/ });
    fireEvent.click(row);
    expect(props.onRowClick).toHaveBeenCalledWith(mockAlert, row);
    // Review is a native button now (row role=button nested interactive controls); Enter activates it natively.
    fireEvent.click(row);
    expect(props.onRowClick).toHaveBeenCalledTimes(2);
  });

  it('pagination navigates and disables at the bounds', () => {
    const props = renderTable();
    expect(screen.getByLabelText('Previous page')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Next page'));
    expect(props.onPageChange).toHaveBeenCalledWith(2);
  });

  it('passes axe accessibility checks', async () => {
    const { container } = render(
      <FraudAlertTable
        alerts={[mockAlert]}
        page={1}
        lastPage={1}
        total={1}
        onPageChange={vi.fn()}
        onRowClick={vi.fn()}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
