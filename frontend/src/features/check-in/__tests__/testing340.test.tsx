import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../offline/services/offlineSyncStore', () => ({
  useOfflineSyncStore: (selector: (s: unknown) => unknown) =>
    selector({ enqueueScan: vi.fn(), isOnline: true, queue: [], isSyncing: false, lastSyncAt: null, syncQueue: vi.fn() }),
}));

// @ts-ignore JS utils
import { checkInVerdict, voidErrorMessage } from '../utils/checkInErrors';
// @ts-ignore JS utils
import { isManualTicketCode, isValidScanPayload, normalizeManualCode } from '../utils/scanCode';
// @ts-ignore JS page module (parseTicketCodes is a named export)
import { parseTicketCodes } from '../pages/BulkCheckInPage';

/**
 * Step 340 check-in testing gaps. Already covered elsewhere: verdict
 * mapping for 404/expired/already/void/fraud/403/429/network + camera
 * + void (errorHandling315/316), search debounce + recent searches +
 * 5s stats refresh (state233), bulk processing/summary
 * (bulkCheckIn206), scan normalization basics (scanVerdict), backend
 * search limit-10/event filter, bulk idempotency, stats incremental,
 * duplicate detection, offline-sync conflicts, export CSV/JSON, rate
 * limits, fraud-held blocking (VenueCheckInEndpointsTest,
 * QRCodeCheckInTest, DeliveryCheckInHardeningTest).
 */
describe('step 340 check-in testing gaps', () => {
  const err = (status: number, message = '', headers: Record<string, string> = {}) => ({
    response: { status, data: { message }, headers },
  });

  it('401 is session-expired even when the body mentions fraud', () => {
    expect(checkInVerdict(err(401, 'fraud held'))).toMatchObject({ kind: 'unauthorized' });
    expect(checkInVerdict(err(401)).message).toMatch(/session expired.*log in/i);
  });

  it('fraud/held verdict wins over already-checked-in and void wording', () => {
    // A held ticket must read as blocked at the door, not as a benign
    // duplicate — staff must not wave it through on the second scan.
    expect(checkInVerdict(err(403, 'Ticket held for fraud review; already checked in')))
      .toMatchObject({ kind: 'fraud' });
    expect(checkInVerdict(err(422, 'blocked: ticket void')))
      .toMatchObject({ kind: 'fraud' });
  });

  it('429 retry-after defaults safely when missing or unparsable', () => {
    expect(checkInVerdict(err(429))).toMatchObject({
      kind: 'rate-limited', retryAfterSeconds: 10,
    });
    expect(checkInVerdict(err(429, '', { 'retry-after': 'soon' })))
      .toMatchObject({ retryAfterSeconds: 10 });
    expect(checkInVerdict(err(429, '', { 'Retry-After': '2.2' })))
      .toMatchObject({ retryAfterSeconds: 3 });
  });

  it('void rate-limit and session errors map to plain copy', () => {
    expect(voidErrorMessage(err(429))).toMatch(/too many void attempts/i);
    expect(voidErrorMessage(err(400))).toMatch(/provide a reason/i);
  });

  it('manual-code boundaries: too short/long or undashed are not manual codes', () => {
    expect(isManualTicketCode('TC-1')).toBe(false); // < 5 chars
    expect(isManualTicketCode('TCK-1')).toBe(true);
    expect(isManualTicketCode(`TCK-${'1'.repeat(30)}`)).toBe(false); // > 32 chars
    expect(isManualTicketCode('TCK1234')).toBe(false); // no dash
    expect(isManualTicketCode('TCK--1234')).toBe(false);
    expect(isValidScanPayload('TC-1')).toBe(false);
    // Long QR blobs stay valid and verbatim.
    const blob = `eyJ${'aB'.repeat(30)}`;
    expect(isValidScanPayload(blob)).toBe(true);
    expect(normalizeManualCode(blob)).toBe(blob);
  });

  it('bulk parse dedupes manual codes case-insensitively, keeps QR payloads verbatim', () => {
    expect(parseTicketCodes('tck-1\nTCK-1, Tck-2; tck-2')).toEqual(['TCK-1', 'TCK-2']);
    const blob = `eyJ${'aB'.repeat(30)}`;
    expect(parseTicketCodes(`${blob}\n${blob}`)).toEqual([blob]);
    expect(parseTicketCodes(null)).toEqual([]);
    expect(parseTicketCodes(undefined)).toEqual([]);
  });
});
