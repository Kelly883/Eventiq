import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mutable store state so each test drives the header pill.
const storeState: Record<string, unknown> = { isOnline: true, isSyncing: false, queue: [] };
vi.mock('../../offline/services/offlineSyncStore', () => ({
  useOfflineSyncStore: (selector: (s: unknown) => unknown) => selector(storeState),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { name: 'Door Staff' }, logout: vi.fn() }),
}));
const showToast = vi.fn();
vi.mock('../../../lib/api', () => ({ api: { get: vi.fn() }, showToast: (...a: unknown[]) => showToast(...a) }));
vi.mock('../components/CameraScanner', () => ({ default: () => <div>camera</div> }));

// @ts-ignore -- JS modules without declarations
import VenueDeskHeader from '../components/VenueDeskHeader';
// @ts-ignore -- JS module without declarations
import CheckInQRScanner from '../components/CheckInQRScanner';

describe('PRD 261 VenueDeskHeader sync status + help', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(storeState, { isOnline: true, isSyncing: false, queue: [] });
  });

  it('shows green Synced when online with nothing pending', () => {
    render(<MemoryRouter><VenueDeskHeader eventId="7" /></MemoryRouter>);
    expect(screen.getByLabelText('Sync status: Synced')).toBeInTheDocument();
  });

  it('shows Offline with pending badge when disconnected with queued scans', () => {
    Object.assign(storeState, { isOnline: false, queue: [{ id: 'a' }, { id: 'b' }] });
    render(<MemoryRouter><VenueDeskHeader eventId="7" /></MemoryRouter>);
    expect(screen.getByLabelText('Sync status: Offline, 2 pending check-ins')).toBeInTheDocument();
    expect(screen.getByText('2 pending')).toBeInTheDocument();
  });

  it('shows Syncing while a sync is in flight', () => {
    Object.assign(storeState, { isOnline: true, isSyncing: true, queue: [{ id: 'a' }] });
    render(<MemoryRouter><VenueDeskHeader /></MemoryRouter>);
    expect(screen.getByLabelText(/Sync status: Syncing/)).toBeInTheDocument();
  });

  it('Help opens a modal covering camera, offline, manual entry and support', () => {
    render(<MemoryRouter><VenueDeskHeader eventId="7" /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    expect(screen.getByRole('dialog', { name: 'Check-in help' })).toBeInTheDocument();
    expect(screen.getByText(/Camera not working/)).toBeInTheDocument();
    expect(screen.getByText('Offline mode')).toBeInTheDocument();
    expect(screen.getByText('Manual entry')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact support' })).toHaveAttribute('href', '/help');
    fireEvent.click(screen.getByRole('button', { name: 'Back to check-in' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('PRD 261 admitted toast + View Analytics', () => {
  beforeEach(() => vi.clearAllMocks());

  it('toast carries attendee name and timestamp; verdict links to analytics', async () => {
    storeState.enqueueScan = vi.fn().mockResolvedValue({
      status: 'admitted',
      message: 'Admitted — check-in confirmed by server.',
      attendeeName: 'Ada Lovelace',
      scannedAt: '2026-12-20T18:30:00.000Z',
    });
    render(<CheckInQRScanner eventId={7} />);
    fireEvent.change(screen.getByLabelText(/Ticket code/i), { target: { value: 'tck-1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
    expect(await screen.findByText(/Admitted: Ada Lovelace \(TCK-1234\) at/)).toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith(
      'Check-in confirmed',
      expect.stringContaining('Ada Lovelace (TCK-1234) checked in at'),
      'success',
    );
    expect(screen.getByRole('link', { name: 'View Analytics' }))
      .toHaveAttribute('href', '/organizer/events/7/analytics');
  });
});
