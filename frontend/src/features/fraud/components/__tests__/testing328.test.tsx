import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RiskBadge } from '../RiskBadge';
import { FilterBar } from '../FilterBar';
import { fraudErrorMessage } from '../../services/fraudApi';

describe('step 328 fraud testing gaps', () => {
  it('error handler maps 401/403/429/500 to friendly copy', () => {
    const err = (status: number) => ({ response: { status, data: { message: 'raw' } } });
    expect(fraudErrorMessage(err(401), 'fb')).toMatch(/Session expired/);
    expect(fraudErrorMessage(err(403), 'fb')).toMatch(/Access Denied/);
    expect(fraudErrorMessage(err(429), 'fb')).toMatch(/Too many requests/);
    expect(fraudErrorMessage(err(500), 'fb')).not.toMatch(/raw/);
  });

  it('RiskBadge colors: low green, medium amber, high orange, critical red', () => {
    const { rerender } = render(<RiskBadge riskLevel="low" riskScore={30} />);
    expect(screen.getByLabelText(/Risk level: Low, score: 30/)).toHaveClass('bg-green-100');
    rerender(<RiskBadge riskLevel="medium" riskScore={31} />);
    expect(screen.getByLabelText(/Medium/)).toHaveClass('bg-amber-100');
    rerender(<RiskBadge riskLevel="high" riskScore={70} />);
    expect(screen.getByLabelText(/High/)).toHaveClass('bg-orange-100');
    rerender(<RiskBadge riskLevel="critical" riskScore={71} />);
    expect(screen.getByLabelText(/Critical/)).toHaveClass('bg-red-100');
  });

  it('date range: end before start is rejected with an error, valid range emits', () => {
    const onFilterChange = vi.fn();
    render(<FilterBar filters={{ start_date: '2026-12-10' }} onFilterChange={onFilterChange} />);
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-12-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/End date must be on or after/);
    expect(onFilterChange).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('To date'), { target: { value: '2026-12-20' } });
    expect(onFilterChange).toHaveBeenCalledWith({ start_date: '2026-12-10', end_date: '2026-12-20' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
