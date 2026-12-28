# Admin runbook — organizer verification

Admin → Organizers shows tier, KYC/KYB status, AML status and payout
eligibility per organizer, plus the manual-review queue.

## Manual review queue
Each item: type, organizer, masked subject (••••last4), provider,
result code, risk. Enter a reason (audited) then Approve/Reject:
- Approve identity/KYB: tier rises immediately; AML screening should
  be rescreened if not clear.
- Reject identity/KYB: status rejected; organizer may retry (budget).
- Approve AML review: clearance stamped (6 months).
- Reject AML review: confirmed hit; payouts stay blocked — escalate
  to compliance owner before any further action.

## Actions (reason always required)
- Revoke verification: full reset to Tier 0 (phone+bank+identity+KYB).
- Revoke identity / business: drops to Tier 1 / Tier 2 respectively.
- Fraud hold / clear: immediate payout block, independent of tier.
- Rescreen AML: fresh provider screening for business + display name.

## Never
- Ask organizers to send BVN/NIN/CAC/TIN by email/chat/support ticket.
- Approve a check you cannot explain in the reason field.
- Clear an AML hit without compliance-owner sign-off.
