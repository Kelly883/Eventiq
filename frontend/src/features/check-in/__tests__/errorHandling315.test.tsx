import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const enqueueScan = vi.hoisted(() => vi.fn());
vi.mock('../../offline/services/offlineSyncStore', () => ({
  useOfflineSyncStore: (selector: (s: unknown) => unknown) =>
    selector({ enqueueScan, isOnline: true, queue: [], history: [] }),
}));
vi.mock('../../../lib/api', () => ({ api: { get: vi.fn(), post: vi.fn() }, showToast: vi.fn() }));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { roles: ['organizer'] } }),
}));
const cameraStart = vi.hoisted(() => vi.fn());
vi.mock('../components/CameraScanner', async (importOriginal) => {
  const actual = await importOriginal<any>();
  const CameraScannerStub = React.forwardRef((_props: any, ref: any) => {
    React.useImperativeHandle(ref, () => ({ start: cameraStart, stop: vi.fn() }));
    return <div>camera-stub</div>;
  });
  CameraScannerStub.displayName = 'CameraScannerStub';
  return { ...actual, default: CameraScannerStub };
});

import { api } from '../../../lib/api';
// @ts-ignore JS util (PRD 315)
import { checkInVerdict, voidErrorMessage, cameraErrorMessage } from '../utils/checkInErrors';
// @ts-ignore JS module
import CheckInQRScanner from '../components/CheckInQRScanner';
// @ts-ignore JS module
import CheckInSearchBar from '../components/CheckInSearchBar';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const err = (status: number, message = 'raw', headers: Record<string, string> = {}) =>
  ({ response: { status, data: { message }, headers } });

describe('PRD 315 QR/check-in error handling', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => { vi.useRealTimers(); });

  it('verdict mapping: not found/expired/already/void/fraud/sold-out/403/429/network', () => {
    expect(checkInVerdict(err(404, 'Ticket not found'))).toMatchObject({ kind: 'not-found' });
    expect(checkInVerdict(err(404)).message).toMatch(/ticket not found.*search/i);
    expect(checkInVerdict(err(422, 'QR code expired'))).toMatchObject({ kind: 'expired' });
    expect(checkInVerdict(err(422, 'QR code expired')).message).toMatch(/qr code expired.*organizer/i);
    const already = checkInVerdict(err(409, 'Already checked in at 2026-12-20T14:32:00'));
    expect(already.kind).toBe('already-checked-in');
    expect(already.message).toMatch(/already checked in at 14:32/i);
    expect(checkInVerdict(err(422, 'Ticket is void'))).toMatchObject({ kind: 'void' });
    expect(checkInVerdict(err(422, 'Ticket is void')).message).toMatch(/this ticket is invalid/i);
    expect(checkInVerdict(err(403, 'Fraud flagged'))).toMatchObject({ kind: 'fraud' });
    expect(checkInVerdict(err(403, 'Fraud flagged')).message).toMatch(/this ticket is blocked.*contact support/i);
    expect(checkInVerdict(err(403, 'Forbidden'))).toMatchObject({ kind: 'forbidden' });
    expect(checkInVerdict(err(403, 'Forbidden')).message).toMatch(/do not have permission to scan.*organizer/i);
    expect(checkInVerdict(err(422, 'Ticket just sold out'))).toMatchObject({ kind: 'sold-out' });
    const limited = checkInVerdict(err(429, 'Too Many', { 'retry-after': '7' }));
    expect(limited).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 7 });
    expect(limited.message).toMatch(/too many scans\. please wait/i);
    expect(checkInVerdict(new Error('Network Error'))).toMatchObject({ kind: 'network' });
    expect(checkInVerdict(new Error('Network Error')).message).toMatch(/network error\. check your connection/i);
    expect(checkInVerdict(err(422, 'Malformed qrCodeData'))).toMatchObject({ kind: 'invalid' });
    expect(checkInVerdict(err(422, 'Malformed qrCodeData')).message).toMatch(/not valid for this event/i);
    expect(checkInVerdict(err(422, 'Decryption failed')).message).toMatch(/qr code corrupted or invalid/i);
    expect(checkInVerdict(err(500, 'SQLSTATE')).message).not.toMatch(/SQLSTATE/);
  });

  it('camera errors distinguish permission / unavailable / in-use', () => {
    expect(cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/please enable camera access/i);
    expect(cameraErrorMessage({ name: 'NotFoundError' })).toMatch(/camera not available on this device.*manual/i);
    expect(cameraErrorMessage({ name: 'NotReadableError' })).toMatch(/camera is in use.*close other apps/i);
    expect(cameraErrorMessage(null)).toMatch(/camera not available/i);
  });

  it('void errors map permission/already-void/reason/network', () => {
    expect(voidErrorMessage(err(403))).toMatch(/do not have permission to void/i);
    expect(voidErrorMessage(err(409, 'already void'))).toMatch(/already void/i);
    expect(voidErrorMessage(err(422, 'reason required'))).toMatch(/provide a reason \(max 500 characters\)/i);
    expect(voidErrorMessage(new Error('Network Error'))).toMatch(/failed to void ticket\. please try again/i);
  });

  const submit = (code: string) => {
    fireEvent.change(screen.getByLabelText(/Ticket code/i), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan' }));
  };

  it('invalid QR shows Invalid QR code, keeps scanning (camera restarts), manual hint', async () => {
    render(<CheckInQRScanner eventId={7} />);
    submit('hello world!');
    expect(await screen.findByText(/invalid qr code/i)).toBeInTheDocument();
    expect(screen.getAllByText(/manual/i).length).toBeGreaterThan(0);
    expect(cameraStart).toHaveBeenCalled();
    expect(enqueueScan).not.toHaveBeenCalled();
  });

  it('expired verdict shows gray badge; already-checked-in amber with time', async () => {
    enqueueScan.mockResolvedValue({ status: 'failed', kind: 'expired', message: 'QR code expired. Please contact the organizer.' });
    const { unmount } = render(<CheckInQRScanner eventId={7} />);
    submit('TCK-1234');
    const badge = await screen.findByText(/expired/i, { selector: 'span' });
    expect(badge.className).toMatch(/gray|slate/);
    unmount();
    enqueueScan.mockResolvedValue({ status: 'already-checked-in', kind: 'already-checked-in', message: 'Already checked in at 14:32' });
    render(<CheckInQRScanner eventId={7} />);
    submit('TCK-1234');
    const amber = await screen.findByText(/already checked in/i, { selector: 'span' });
    expect(amber.className).toMatch(/amber/);
    expect(screen.getAllByText(/14:32/).length).toBeGreaterThan(0);
  });

  it('429 verdict shows countdown and disables scanning until it elapses', async () => {
    vi.useFakeTimers();
    enqueueScan.mockResolvedValue({ status: 'failed', kind: 'rate-limited', retryAfterSeconds: 3, message: 'Too many scans. Please wait a moment.' });
    render(<CheckInQRScanner eventId={7} />);
    submit('TCK-1234');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText(/too many scans/i)).toBeInTheDocument();
    expect(screen.getAllByText(/3s|3 seconds/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /scan|wait/i })).toBeDisabled();
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(screen.getByRole('button', { name: 'Scan' })).not.toBeDisabled();
  });

  it('queued offline verdict says Cached - will sync when online, not admitted', async () => {
    enqueueScan.mockResolvedValue({ status: 'queued', message: 'Cached - will sync when online — not admitted yet.' });
    render(<CheckInQRScanner eventId={7} />);
    submit('TCK-1234');
    expect(await screen.findByText(/cached - will sync when online/i)).toBeInTheDocument();
    expect(screen.getByText(/not admitted/i)).toBeInTheDocument();
  });

  it('void flow: reason over 500 blocked with message; 403 friendly; success confirms', async () => {
    mockedApi.get.mockResolvedValue({ data: { results: [{ id: 5, ticketId: 'TCK-5', attendeeName: 'Ada', status: 'valid', tierName: 'GA', eventTitle: 'Show' }] } });
    render(<CheckInSearchBar eventId={7} />);
    fireEvent.change(screen.getByLabelText(/search attendees/i), { target: { value: 'ada' } });
    fireEvent.click(await screen.findByRole('button', { name: /void/i }, { timeout: 3000 }));
    const reason = await screen.findByLabelText(/reason/i);
    fireEvent.change(reason, { target: { value: 'x'.repeat(501) } });
    fireEvent.click(screen.getByRole('button', { name: /confirm void/i }));
    expect(await screen.findByText(/provide a reason \(max 500 characters\)/i)).toBeInTheDocument();
    expect(mockedApi.post).not.toHaveBeenCalled();
    fireEvent.change(reason, { target: { value: 'fraud' } });
    mockedApi.post.mockRejectedValueOnce(err(403, 'Forbidden raw'));
    fireEvent.click(screen.getByRole('button', { name: /confirm void/i }));
    expect(await screen.findByText(/do not have permission to void/i)).toBeInTheDocument();
    expect(screen.queryByText(/Forbidden raw/)).not.toBeInTheDocument();
    mockedApi.post.mockResolvedValue({ data: {} });
    fireEvent.click(screen.getByRole('button', { name: /confirm void/i }));
    expect(await screen.findByText(/ticket voided successfully/i)).toBeInTheDocument();
  });
});
