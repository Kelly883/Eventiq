import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// @ts-ignore -- JS util module
import { isValidScanPayload, normalizeManualCode, isManualTicketCode } from '../utils/scanCode';

const enqueueScan = vi.fn();
vi.mock('../../offline/services/offlineSyncStore', () => ({
  useOfflineSyncStore: (selector: (s: unknown) => unknown) =>
    selector({ enqueueScan, isOnline: true, queue: [], history: [] }),
}));
vi.mock('../components/CameraScanner', () => ({
  default: () => <div>camera</div>,
}));

// @ts-ignore -- JS module without declarations
import CheckInQRScanner from '../components/CheckInQRScanner';

describe('scan code normalization/validation', () => {
  it('manual TCK codes are case-normalized and accepted', () => {
    expect(normalizeManualCode('  tck-1234 ')).toBe('TCK-1234');
    expect(normalizeManualCode('ei-tck-1001')).toBe('EI-TCK-1001');
    expect(isValidScanPayload('TCK-1')).toBe(true);
    expect(isValidScanPayload('tck-1234')).toBe(true);
    expect(isManualTicketCode('TCK-1234')).toBe(true);
  });

  it('QR payloads are never case-normalized', () => {
    const payload = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ0aWNrZXQiOiJhQkMifQ.signature-part';
    expect(normalizeManualCode(payload)).toBe(payload);
    expect(isValidScanPayload(payload)).toBe(true);
  });

  it('garbage is rejected', () => {
    expect(isValidScanPayload('')).toBe(false);
    expect(isValidScanPayload('hello')).toBe(false);
    expect(isValidScanPayload('a b c')).toBe(false);
  });
});

describe('CheckInQRScanner verdicts', () => {
  beforeEach(() => vi.clearAllMocks());

  const submit = (code: string) => {
    fireEvent.change(screen.getByLabelText(/Ticket code/i), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
  };

  it('manual lowercase code is normalized; admitted only on server verdict', async () => {
    enqueueScan.mockResolvedValue({ status: 'admitted', message: 'Admitted — check-in confirmed by server.' });
    render(<CheckInQRScanner eventId={7} />);
    submit('tck-1234');
    expect(await screen.findByText(/Admitted: TCK-1234/)).toBeInTheDocument();
    expect(enqueueScan).toHaveBeenCalledWith('TCK-1234', 7);
  });

  it('queued scan is labelled not admitted, never success', async () => {
    enqueueScan.mockResolvedValue({
      status: 'queued',
      message: 'Queued offline — not admitted yet. It will sync when connection returns.',
    });
    render(<CheckInQRScanner eventId={7} />);
    submit('TCK-1234');
    expect(await screen.findByText(/not admitted yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/^Admitted:/)).not.toBeInTheDocument();
  });

  it('server rejection shows Not admitted with the reason and keeps the code', async () => {
    enqueueScan.mockResolvedValue({ status: 'failed', message: 'Ticket held for fraud review' });
    render(<CheckInQRScanner eventId={7} />);
    submit('TCK-1234');
    expect(await screen.findByText(/Not admitted: TCK-1234 — Ticket held/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Ticket code/i)).toHaveValue('TCK-1234');
  });
  it('PRD 232: rapid re-scan of same code is debounced to one API call', async () => {
    enqueueScan.mockResolvedValue({ status: 'admitted', message: 'ok' });
    render(<CheckInQRScanner eventId={7} />);
    submit('TCK-1234');
    expect(await screen.findByText(/Admitted: TCK-1234/)).toBeInTheDocument();
    submit('TCK-1234');
    await waitFor(() => expect(enqueueScan).toHaveBeenCalledTimes(1));
    // A different code is not blocked by the debounce.
    submit('TCK-5678');
    await waitFor(() => expect(enqueueScan).toHaveBeenCalledTimes(2));
    expect(enqueueScan).toHaveBeenLastCalledWith('TCK-5678', 7);
  });
});
