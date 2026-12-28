# AML screening and operations

- Screening hooks: on Tier 2 pass (legal name), Tier 3 pass
  (business + directors), admin rescreen, and expiry-driven rescreen
  (AML clearance valid 6 months; Tier 2+ payouts require current clear).
- Outcomes: `clear` (payouts per tier), `review` (payouts paused,
  admin queue), `hit` (payouts blocked; admin reject confirms hit,
  approve clears with reason). Provider error fails closed to review.
- This is screening *plumbing*, not a compliance programme: EventIQ
  still needs an AML policy, MLRO/compliance owner, STR process with
  NFIU if in scope, transaction monitoring thresholds, and records
  retention — take Nigerian counsel/compliance advice before scaling
  payout volume. Ticketing is not a bank/PSP licence; payouts run
  through Paystack/Flutterwave.
- Ops cadence: daily manual-review queue, weekly AML expiry list,
  monthly provider failure-rate + attempt-abuse review.
- Attempt budget: 5 failed/manual attempts per check type per 24h
  (`KYC_MAX_ATTEMPTS_PER_DAY`) plus route throttling.
