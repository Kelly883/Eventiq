import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
// @ts-ignore JSX components
import { UserTable } from '../components/users/UserTable';
// @ts-ignore
import { EventTable } from '../components/events/EventTable';
// @ts-ignore
import { PaymentTable } from '../components/payments/PaymentTable';

describe('step 211 admin tables', () => {
  it('user row is keyboard-operable via a real button, table labelled/scoped', () => {
    const onRowClick = vi.fn();
    render(<UserTable loading={false} users={[{ id: 'u1', name: 'Ada', email: 'a@x.ng', role: 'organizer', status: 'active' }]} onRowClick={onRowClick} />);
    expect(screen.getByRole('table', { name: 'Users' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Email' })).toHaveAttribute('scope', 'col');
    fireEvent.click(screen.getByRole('button', { name: 'View user Ada' }));
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });
  it('event/payment empty + loading states are announced', () => {
    const { rerender } = render(<EventTable loading={false} events={[]} onRowClick={vi.fn()} />);
    expect(screen.getByText('No events found')).toBeInTheDocument();
    rerender(<PaymentTable loading payments={[]} onRowClick={vi.fn()} />);
    expect(screen.getByRole('status', { name: 'Loading payments' })).toBeInTheDocument();
  });
});
