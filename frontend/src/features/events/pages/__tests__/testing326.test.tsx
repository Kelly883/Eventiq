import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const apiPost = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: (...a: unknown[]) => apiPost(...a), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  showToastWithAction: vi.fn(),
}));

// @ts-expect-error plain JSX page
import EventCreatePage from '../EventCreatePage';
// @ts-ignore JS util without declarations
import { validateEventTiers } from '../../utils/tierValidation';

describe('step 326 event creation testing gaps', () => {
  beforeEach(() => apiPost.mockReset());

  it('tier validation: price must be > 0 (no free tiers), quantity > 0', () => {
    expect(validateEventTiers([{ name: 'A', price: -5, quantity: 10 }])['tierPrice-0'])
      .toMatch(/free tiers are not supported/);
    expect(validateEventTiers([{ name: 'A', price: 100, quantity: 0 }])['tierQuantity-0'])
      .toMatch(/greater than 0/);
    expect(validateEventTiers([{ name: 'A', price: 100, quantity: 10 }])).toEqual({});
  });

  it('create: title/start/capacity required, end before start blocked, fix then publishes', async () => {
    apiPost.mockResolvedValue({ data: { data: { id: 9 } } });
    const { container } = render(<MemoryRouter><EventCreatePage /></MemoryRouter>);
    const set = (name: string, value: string) =>
      fireEvent.change(container.querySelector(`input[name="${name}"]`)!, { target: { value } });

    fireEvent.click(screen.getByRole('button', { name: 'Publish Event' }));
    expect(await screen.findByText('Event title is required')).toBeInTheDocument();
    expect(screen.getByText('Start date is required')).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('e.g. Summer Concert 2025'), { target: { value: 'Gig' } });
    set('startDate', '2027-01-10'); set('startTime', '18:00');
    set('endDate', '2027-01-10'); set('endTime', '17:00'); // end before start
    fireEvent.change(screen.getByPlaceholderText('e.g. 500'), { target: { value: '100' } });
    fireEvent.change(screen.getByPlaceholderText('25.00'), { target: { value: '2500' } });
    fireEvent.change(screen.getByPlaceholderText('100'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish Event' }));
    expect(await screen.findByText(/End must be after the start/)).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();

    set('endTime', '22:00');
    fireEvent.click(screen.getByRole('button', { name: 'Publish Event' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost.mock.calls[0][0]).toBe('/organizer/events');
  });
});
