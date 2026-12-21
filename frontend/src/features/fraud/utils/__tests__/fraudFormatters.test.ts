import { describe, expect, it } from 'vitest';
import {
  formatCurrency,
  formatRiskScore,
  getDetectionMethodLabel,
  getEventTypeLabel,
  getRiskLevelColor,
} from '../fraudFormatters';
import type { FraudEvent } from '../../types/fraud';
import { formatCheckInTime, getRiskLevelColor as checkInColor } from '../../../check-in/types';

describe('step 94 fraud formatters', () => {
  it('formats risk scores and colors', () => {
    expect(formatRiskScore(85.5)).toBe('85.5');
    expect(formatRiskScore(null)).toBe('—');
    expect(getRiskLevelColor('low')).toBe('text-green-600');
    expect(getRiskLevelColor('medium')).toBe('text-amber-600');
    expect(getRiskLevelColor('critical')).toBe('text-red-600');
    expect(getRiskLevelColor(undefined)).toBe('text-gray-600');
  });
  it('labels event types and detection methods', () => {
    expect(getEventTypeLabel('duplicate_checkin')).toBe('Duplicate Check-in');
    expect(getEventTypeLabel('some_new_type')).toBe('Some New Type');
    expect(getEventTypeLabel(null)).toBe('Unknown');
    expect(getDetectionMethodLabel('rule_based')).toBe('Rule-based');
    expect(getDetectionMethodLabel('qr_validation')).toBe('QR Validation');
  });
  it('re-exports formatCurrency', () => {
    expect(formatCurrency(1000, 'NGN')).toContain('1,000');
  });
  it('FraudEvent type accepts the resource shape', () => {
    const event: FraudEvent = {
      id: '1', orderId: null, userId: 'u', eventType: 'checkout_risk_check',
      riskScore: 85.5, riskLevel: 'high', detectionMethod: 'rule_based',
      fraudFactors: [{ code: 'velocity_exceeded', label: 'V', points: 10 }],
      paymentDetails: { cardLast4: '4242' }, velocityMetrics: { ordersIn24h: 3 },
      deviceInfo: { ipAddress: '127.0.0.1' }, duplicateTicketInfo: null,
      userEmail: null, ticketId: null, eventId: null, detectedAt: null,
      firstCheckInAt: null, firstCheckInBy: null, secondCheckInAt: null,
      secondCheckInBy: null, notes: null, sessionId: null, ipAddress: null,
      cardFingerprint: null, amount: null, currency: null,
      gatewayResponseCode: null, automatedActionTaken: null, source: null,
      paymentIntentId: null, chargebackFlag: false, authenticationMethod: null,
      cardCountry: null, deviceFingerprint: null, paymentMethod: null,
      paymentGateway: null, userOrdersLast24h: null, userSpendLast24h: null,
      userAgent: null, referrer: null, promoCode: null, escalatedTo: null,
      escalatedAt: null, resolution: null, evidenceSnapshot: null,
      isArchived: false, archivedAt: null, orderTotal: null,
      ticketQuantity: null, billingCountry: null, billingZip: null,
      shippingBillingMatch: false, orderStatus: null, deviceType: null,
      proxyVpnDetected: false, ipReputationScore: null, accountAgeDays: null,
      status: 'pending', reviewedBy: null, reviewNotes: null, reviewedAt: null,
      createdAt: null, updatedAt: null,
    };
    expect(event.riskScore).toBe(85.5);
  });
});

describe('step 98 check-in helpers', () => {
  it('guards invalid dates and colors critical', () => {
    expect(formatCheckInTime('not-a-date')).toBe('Not checked in');
    expect(formatCheckInTime(null)).toBe('Not checked in');
    expect(checkInColor('critical')).toBe('text-red-700');
  });
});
