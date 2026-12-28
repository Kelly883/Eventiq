# Privacy and data handling (NDPA)

- Raw BVN/NIN/CAC/TIN and date of birth are **never stored, logged or
  returned**. They exist only in the request and the provider call.
- Stored per organizer: last4, HMAC-SHA256 hash (app-key keyed, for
  duplicate-identity detection), provider + reference, match
  booleans, risk level, timestamps/expiry. Business name/type stored
  for KYB; directors' names stored in the check metadata for review.
- Consent is required (`consent: accepted`) before any provider call;
  purpose: identity/business verification and AML screening for
  payout eligibility. Update the privacy policy before live use.
- Duplicate BVN/NIN or CAC already verified on another organizer goes
  to manual review without revealing the other account.
- Access: organizer sees own masked status; admins see masked queue
  (no hashes). Every pass/fail/review/revoke/rescreen is audit-logged
  with masked identifiers only.
- Retention: verification checks are compliance records — retain per
  counsel's schedule (typically years), then purge; revoking a tier
  clears the organizer's hash/last4 immediately.
- Breach note: hashes are keyed HMACs, not reversible; still treat
  the checks table as sensitive and restrict DB access.
