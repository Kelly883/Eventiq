import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const enqueueScan = vi.hoisted(() => vi.fn());
vi.mock('../../offline/services/offlineSyncStore', () => ({
  useOfflineSyncStore: (selector: (s: unknown) => unknown) =>
    selector({ enqueueScan, isOnline: true, queue: [], history: [], isSyncing: false, lastSyncAt: null, syncQueue: vi.fn() }),
}));
vi.mock('../components', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return {
    ...actual,
    CheckInNavigation: () => <nav>tabs</nav>,
    VenueDeskHeader: () => <div>desk</div>,
    EventContextBanner: () => <div>event banner</div>,
    OfflineIndicator: actual.OfflineIndicator,
  };
});
vi.mock('../hooks/useVenueEvent', () => ({
  useVenueEvent: () => ({ event: { title: 'Gala' }, eventName: 'Gala', loading: false, notFound: false, error: '', refetch: vi.fn() }),
  isValidEventId: (id: unknown) => /^\d+$/.test(String(id)),
}));
vi.mock('../../analytics/components/EventSelector', () => ({ default: () => <div>selector</div> }));
const apiGet = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({
  api: { get: (...a: unknown[]) => apiGet(...a), post: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { roles: ['venue_staff'] } }),
}));

// @ts-ignore JS module
import BulkCheckInPage from '../pages/BulkCheckInPage';
// @ts-ignore JS module
import CheckInSearchBar from '../components/CheckInSearchBar';
import { OfflineIndicator } from '../components/OfflineIndicator';

const renderBulk = () => render(
  <MemoryRouter initialEntries={['/check-in/7/bulk']}>
    <Routes><Route path="/check-in/:eventId/bulk" element={<BulkCheckInPage />} /></Routes>
  </MemoryRouter>,
);

describe('PRD 316 check-in error handling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('bulk: >100 tickets rejected with count, nothing processed', async () => {
    renderBulk();
    const codes = Array.from({ length: 101 }, (_, i) => `TCK-${1000 + i}`).join('\n');
    fireEvent.change(screen.getByLabelText(/Ticket codes/), { target: { value: codes } });
    fireEvent.click(screen.getByRole('button', { name: 'Check In All' }));
    expect(await screen.findByText(/Maximum 100 tickets per batch\. You entered 101\./)).toBeInTheDocument();
    expect(enqueueScan).not.toHaveBeenCalled();
  });

  it('bulk: malformed input rejected with format hint, nothing processed', async () => {
    renderBulk();
    fireEvent.change(screen.getByLabelText(/Ticket codes/), { target: { value: 'TCK-1234\nhello!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check In All' }));
    expect(await screen.findByText(/Invalid ticket ID format\. Use one per line or comma-separated\./)).toBeInTheDocument();
    expect(enqueueScan).not.toHaveBeenCalled();
  });

  it('bulk: export failure is plain-language with a Retry button', async () => {
    apiGet.mockRejectedValue({ response: { status: 500, data: { message: 'SQLSTATE boom' } } });
    renderBulk();
    fireEvent.click(screen.getByRole('button', { name: 'Download Report' }));
    expect(await screen.findByText(/Export failed\. Try again\./)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('bulk: 429 stops the batch, disables check-in for 60s', async () => {
    enqueueScan.mockResolvedValue({
      status: 'failed', kind: 'rate-limited', retryAfterSeconds: 60,
      message: 'Too many check-ins. Please wait 60 seconds.',
    });
    renderBulk();
    fireEvent.change(screen.getByLabelText(/Ticket codes/), { target: { value: 'TCK-1111\nTCK-2222' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check In All' }));
    expect(await screen.findByText(/Too many check-ins\. Please wait 60 seconds\./)).toBeInTheDocument();
    expect(enqueueScan).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Wait 60s|Check In All/ })).toBeDisabled();
  });

  it('search: <2 chars shows hint; failure keeps previous results; empty is friendly', async () => {
    apiGet.mockResolvedValueOnce({
      data: { results: [{ id: 1, ticketId: 'TCK-1234', attendeeName: 'Ada Lovelace', status: 'valid' }] },
    });
    render(<MemoryRouter><CheckInSearchBar eventId={7} /></MemoryRouter>);
    const input = screen.getByLabelText(/Search attendees/i);
    fireEvent.change(input, { target: { value: 'a' } });
    expect(await screen.findByText(/Search requires at least 2 characters/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'ada' } });
    expect(await screen.findByText(/Ada Lovelace/, undefined, { timeout: 3000 })).toBeInTheDocument();
    apiGet.mockRejectedValueOnce(new Error('Network Error'));
    fireEvent.change(input, { target: { value: 'adax' } });
    expect(await screen.findByText(/Search failed/i, undefined, { timeout: 3000 })).toBeInTheDocument();
    // Previous results stay on screen.
    expect(screen.getByText(/Ada Lovelace/)).toBeInTheDocument();
  });

  it('search: no results shows friendly message', async () => {
    apiGet.mockResolvedValue({ data: { results: [] } });
    render(<MemoryRouter><CheckInSearchBar eventId={7} /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Search attendees/i), { target: { value: 'zzzz' } });
    expect(await screen.findByText(/No tickets found\. Try a different search\./, undefined, { timeout: 3000 })).toBeInTheDocument();
  });

  it('offline banner explains queueing', () => {
    render(<OfflineIndicator isOnline={false} queueCount={2} />);
    expect(screen.getByText(/You're offline\. Check-ins will be queued/)).toBeInTheDocument();
  });
});
