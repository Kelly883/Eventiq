import { describe, expect, expectTypeOf, it } from 'vitest';
import { APPEAL_STATUS, REFUND_METHOD, REFUND_REASON, REFUND_STATUS } from '../enums';
import type { RefundAppeal, RefundPolicy, RefundRequest } from '../refund';

// Step 101: TS types mirror RefundRequestResource/RefundPolicyResource,
// including eager-loaded relations the resource emits.
describe('refund types (step 101)', () => {
  it('runtime enum constants cover the PRD values', () => {
    expect(Object.values(REFUND_STATUS)).toEqual(
      expect.arrayContaining(['pending', 'approved', 'rejected', 'processing', 'completed', 'failed']),
    );
    expect(Object.values(REFUND_REASON)).toEqual(
      expect.arrayContaining(['event_cancelled', 'personal_circumstances', 'duplicate_purchase', 'other']),
    );
    expect(Object.values(REFUND_METHOD)).toEqual(
      expect.arrayContaining(['original_payment_method', 'store_credit', 'alternative_payment_method']),
    );
    expect(Object.values(APPEAL_STATUS)).toEqual(['pending', 'approved', 'rejected']);
  });

  it('RefundRequest carries eager-loaded ticket/user/event relations', () => {
    expectTypeOf<RefundRequest['ticket']>().toEqualTypeOf<
      | {
          readonly id: string;
          readonly status: string | null;
          readonly event: { readonly id: number; readonly title: string } | null;
        }
      | null
      | undefined
    >();
    expectTypeOf<RefundRequest['user']>().toEqualTypeOf<
      { readonly id: string; readonly name: string; readonly email: string } | null | undefined
    >();
    expectTypeOf<RefundRequest['event']>().toEqualTypeOf<
      { readonly id: number; readonly title: string; readonly startDatetime: string | null } | null | undefined
    >();
    expectTypeOf<RefundRequest['originalAmount']>().toEqualTypeOf<string>();
    expectTypeOf<RefundPolicy['allowedRefundMethods']>().toEqualTypeOf<
      import('../enums').RefundMethod[] | null
    >();
    expectTypeOf<RefundAppeal['status']>().toEqualTypeOf<import('../enums').AppealStatus>();
  });
});
