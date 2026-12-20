import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { normalizeEventDetail } from '../hooks/useEvents';
import EventDetailWidget from '../components/EventDetailWidget';

vi.mock('../hooks/useEvents', async (importOriginal) => {
  const original: any = await importOriginal();
  return { ...original, useEventDetail: vi.fn() };
});
import { useEventDetail } from '../hooks/useEvents';

const now = Date.now();
const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

describe('step198 pricing window status', () => {
  it('normalize preserves end/active/countdown', () => {
    const detail: any = normalizeEventDetail({
      event: {
        id: 1, title: 'Gala', tiers: [],
        pricingTimeline: [{
          label: 'Early', price: 100, date: iso(-86400000),
          endDateTime: iso(86400000), isActive: true, countdownSeconds: 86400,
        }],
      },
    });
    expect(detail.pricing_timeline[0]).toEqual(expect.objectContaining({
      endDate: expect.any(String), isActive: true, countdownSeconds: 86400,
    }));
  });

  it('currently-active window renders active, not past', () => {
    (useEventDetail as any).mockReturnValue({
      data: {
        id: 1, title: 'Gala', status: 'published', tiers: [],
        pricing_timeline: [
          {
            label: 'Early', price: 100, date: iso(-86400000),
            endDate: iso(86400000), isActive: true, countdownSeconds: 86400,
          },
          {
            label: 'Late', price: 200, date: iso(86400000),
            endDate: iso(2 * 86400000), isActive: false, countdownSeconds: 86400,
          },
        ],
      },
      isLoading: false, isError: false,
    });
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <EventDetailWidget eventId={1} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByText(/active now/i)).toBeInTheDocument();
    expect(screen.getByText(/in 1d/i)).toBeInTheDocument();
  });
});
