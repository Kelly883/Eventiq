import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const enqueueScan = vi.fn();
vi.mock('../../offline/services/offlineSyncStore', () => ({
  useOfflineSyncStore: (selector: (s: unknown) => unknown) =>
    selector({ enqueueScan, isOnline: true, queue: [], isSyncing: false, lastSyncAt: null, syncQueue: vi.fn() }),
}));
vi.mock('../components', () => ({
  CheckInNavigation: () => <nav>tabs</nav>,
  VenueDeskHeader: () => <div>desk</div>,
  EventContextBanner: () => <div>event banner</div>,
  OfflineIndicator: () => <div>Online</div>,
}));
vi.mock('../hooks/useVenueEvent', () => ({
  useVenueEvent: () => ({ event: { title: 'Gala' }, eventName: 'Gala', loading: false, notFound: false, error: '' }),
}));
vi.mock('../../analytics/components/EventSelector', () => ({ default: () => <div>selector</div> }));
const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({ api: { get: (...a: unknown[]) => apiGet(...a) }, showToast: vi.fn() }));

// @ts-ignore -- JS module without declarations
import BulkCheckInPage, { parseTicketCodes } from '../pages/BulkCheckInPage';

describe('PRD 206 bulk check-in', () => {
  beforeEach(() => vi.clearAllMocks());

  it('parses lines/commas and dedupes', () => {
    expect(parseTicketCodes('TCK-1\nTCK-2, TCK-1; TCK-3')).toEqual(['TCK-1', 'TCK-2', 'TCK-3']);
    expect(parseTicketCodes('  ')).toEqual([]);
  });

  it('processes each code via enqueueScan and summarises verdicts honestly', async () => {
    enqueueScan
      .mockResolvedValueOnce({ status: 'admitted', message: 'Admitted — confirmed.' })
      .mockResolvedValueOnce({ status: 'already-checked-in', message: 'Already checked in.' })
      .mockResolvedValueOnce({ status: 'failed', message: 'Ticket held for fraud review' })
      .mockResolvedValueOnce({ status: 'queued', message: 'Queued offline.' });
    render(
      <MemoryRouter initialEntries={['/check-in/7/bulk']}>
        <Routes><Route path="/check-in/:eventId/bulk" element={<BulkCheckInPage />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText(/Ticket codes/), {
      target: { value: 'TCK-1\nTCK-2,TCK-3\nTCK-4' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check In All' }));
    expect(await screen.findByText(/1 checked in successfully · 1 already checked in · 1 failed · 1 queued offline/)).toBeInTheDocument();
    expect(enqueueScan).toHaveBeenCalledTimes(4);
    expect(enqueueScan).toHaveBeenCalledWith('TCK-1', 7);
    expect(screen.getByText(/Ticket held for fraud review/)).toBeInTheDocument();
  });
});
