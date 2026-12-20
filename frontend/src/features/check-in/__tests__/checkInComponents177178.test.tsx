import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import StatusBadge from '../components/StatusBadge';
import CheckInTicketCard from '../components/CheckInTicketCard';
import OfflineIndicator from '../components/OfflineIndicator';
import DuplicateWarning from '../components/DuplicateWarning';

const enqueueScan = vi.fn();
vi.mock('../../offline/services/offlineSyncStore', () => ({
  useOfflineSyncStore: (selector: (s: unknown) => unknown) =>
    selector({ enqueueScan, isOnline: true, queue: [], history: [] }),
}));
vi.mock('../../../lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { roles: ['organizer'] } }),
}));
import { api } from '../../../lib/api';
// @ts-ignore JS module
import CheckInSearchBar from '../components/CheckInSearchBar';
// @ts-ignore JS module
import CheckInStatsDisplay from '../components/CheckInStatsDisplay';
// @ts-ignore JS module
import CameraScanner from '../components/CameraScanner';

describe('PRD 177/178 check-in components', () => {
  beforeEach(() => vi.clearAllMocks());

  it('StatusBadge: colours + text, checked-in timestamp', () => {
    render(<><StatusBadge status="valid" /><StatusBadge status="checked_in" checkedInAt="2026-12-20T14:32:00" /><StatusBadge status="fraud_flagged" /></>);
    expect(screen.getByText('Valid').className).toMatch(/green/);
    expect(screen.getByText(/Already checked in at/)).toBeInTheDocument();
    expect(screen.getByText(/Fraud flagged/).className).toMatch(/red/);
  });

  it('TicketCard: valid offers check-in; fraud-held never does', () => {
    const onCheckIn = vi.fn();
    const base = { id: 1, ticketId: 'TCK-1', attendeeName: 'Ada', tierName: 'VIP', eventTitle: 'Show', status: 'valid' };
    const { rerender } = render(<CheckInTicketCard ticket={base} onCheckIn={onCheckIn} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check In' }));
    expect(onCheckIn).toHaveBeenCalled();
    rerender(<CheckInTicketCard ticket={{ ...base, fraudHeld: true }} onCheckIn={onCheckIn} />);
    expect(screen.queryByRole('button', { name: 'Check In' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/do not admit/i).length).toBeGreaterThan(0);
  });

  it('OfflineIndicator online/offline, last sync, manual sync', () => {
    const onSync = vi.fn();
    const { rerender } = render(<OfflineIndicator isOnline={false} lastSyncAt="2026-12-20T10:00:00Z" queueCount={2} onSync={onSync} />);
    expect(screen.getByText(/You're offline\. Check-ins will be queued/)).toBeInTheDocument();
    expect(screen.getByText(/Last sync:/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Sync Now/ })).not.toBeInTheDocument();
    rerender(<OfflineIndicator isOnline queueCount={2} onSync={onSync} />);
    fireEvent.click(screen.getByRole('button', { name: /Sync Now \(2\)/ }));
    expect(onSync).toHaveBeenCalled();
  });

  it('DuplicateWarning: no fake override without handler; override fires when supplied', () => {
    const onCancel = vi.fn(); const onOverride = vi.fn();
    const ev = { riskLevel: 'high', previousCheckedInAt: '2026-12-20T14:00:00Z', previousStaffName: 'Sam', ticketCode: 'TCK-1' };
    const { rerender } = render(<DuplicateWarning fraudEvent={ev} onCancel={onCancel} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Duplicate check-in/);
    expect(screen.getByText(/by Sam/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Override/ })).not.toBeInTheDocument();
    rerender(<DuplicateWarning fraudEvent={ev} onCancel={onCancel} onConfirmOverride={onOverride} />);
    fireEvent.click(screen.getByRole('button', { name: /Override duplicate/ }));
    expect(onOverride).toHaveBeenCalled();
  });

  it('StatsDisplay stats object incl. void, loading and error retry', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<CheckInStatsDisplay stats={{ totalCapacity: 100, totalCheckedIn: 40, totalRemaining: 55, totalVoid: 5 }} />);
    expect(screen.getByText(/40 \/ 100/)).toBeInTheDocument();
    expect(screen.getByText(/5 void/)).toBeInTheDocument();
    rerender(<CheckInStatsDisplay isLoading />);
    expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
    rerender(<CheckInStatsDisplay error="Stats down" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('CameraScanner: permission denied message + imperative setScannedData', async () => {
    const onScan = vi.fn();
    const ref = React.createRef<any>();
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: vi.fn().mockRejectedValue(Object.assign(new Error('denied'), { name: 'NotAllowedError' })) }, configurable: true });
    render(<CameraScanner ref={ref} onScan={onScan} />);
    fireEvent.click(screen.getByRole('button', { name: /Start Camera/ }));
    expect(await screen.findByText(/Please enable camera access/)).toBeInTheDocument();
    ref.current.setScannedData('TCK-9');
    expect(onScan).toHaveBeenCalledWith('TCK-9');
  });

  it('SearchBar debounces, minChars, renders TicketCard, clears after admitted check-in', async () => {
    (api.get as any).mockResolvedValue({ data: { results: [{ id: 1, ticketId: 'TCK-1', attendeeName: 'Ada Lovelace', tierName: 'VIP', status: 'valid', qrCodeData: 'payload' }] } });
    enqueueScan.mockResolvedValue({ status: 'admitted', message: 'Admitted — confirmed.' });
    render(<CheckInSearchBar eventId={7} />);
    const input = screen.getByLabelText(/Search attendees/i);
    fireEvent.change(input, { target: { value: 'a' } });
    await new Promise((r) => setTimeout(r, 350));
    expect(api.get).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'ada' } });
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Check In' }));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(enqueueScan).toHaveBeenCalledWith('payload', 7);
  });

  it('PRD205 badges: expired gray, void invalid; Mark Void posts reason', async () => {
    const { rerender } = render(<><StatusBadge status="expired" /><StatusBadge status="void" /></>);
    expect(screen.getByText('QR code expired').className).toMatch(/slate/);
    expect(screen.getByText(/this ticket is invalid/)).toBeInTheDocument();
    rerender(<div />);

    (api.get as any).mockResolvedValue({ data: { results: [{ id: 1, ticketId: 'TCK-1', attendeeName: 'Ada Lovelace', tierName: 'VIP', status: 'valid', qrCodeData: 'payload' }] } });
    (api as any).post.mockResolvedValue({ data: { message: 'Ticket has been voided.' } });
    render(<CheckInSearchBar eventId={7} />);
    fireEvent.change(screen.getByLabelText(/Search attendees/i), { target: { value: 'ada' } });
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Mark Void' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Counterfeit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Void' }));
    await waitFor(() => expect((api as any).post).toHaveBeenCalledWith('/tickets/1/void', { reason: 'Counterfeit' }));
    expect(await screen.findByText('Ticket voided successfully.')).toBeInTheDocument();
  });
});
