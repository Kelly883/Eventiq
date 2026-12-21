import { describe, it, expect } from 'vitest';
import type { FraudEvent } from '../fraud';

// Step 94: mirrors FraudEventResource's 63 serialized keys exactly.
// `satisfies` fails typecheck if a field is dropped/renamed here.
const sample = {
  id: 'x', orderId: null, userId: null, userEmail: null, ticketId: null,
  eventId: null, eventType: null, riskScore: 0, riskLevel: null,
  detectionMethod: null, fraudFactors: null, paymentDetails: null,
  velocityMetrics: null, deviceInfo: null, duplicateTicketInfo: null,
  detectedAt: null, firstCheckInAt: null, firstCheckInBy: null,
  secondCheckInAt: null, secondCheckInBy: null, status: 'pending',
  reviewedBy: null, reviewNotes: null, reviewedAt: null, notes: null,
  sessionId: null, ipAddress: null, cardFingerprint: null, amount: null,
  currency: null, gatewayResponseCode: null, automatedActionTaken: null,
  source: null, paymentIntentId: null, chargebackFlag: false,
  authenticationMethod: null, cardCountry: null, deviceFingerprint: null,
  paymentMethod: null, paymentGateway: null, userOrdersLast24h: null,
  userSpendLast24h: null, userAgent: null, referrer: null, promoCode: null,
  escalatedTo: null, escalatedAt: null, resolution: null,
  evidenceSnapshot: null, isArchived: false, archivedAt: null,
  orderTotal: null, ticketQuantity: null, billingCountry: null,
  billingZip: null, shippingBillingMatch: false, orderStatus: null,
  deviceType: null, proxyVpnDetected: false, ipReputationScore: null,
  accountAgeDays: null, createdAt: null, updatedAt: null,
} satisfies FraudEvent;

describe('FraudEvent type (step 94)', () => {
  it('covers all 63 FraudEventResource fields', () => {
    expect(Object.keys(sample)).toHaveLength(63);
  });
});
