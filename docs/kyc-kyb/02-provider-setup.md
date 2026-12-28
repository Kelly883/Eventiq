# Provider setup (BVN/NIN, CAC/TIN, AML)

Use a licensed Nigerian verification provider (e.g. Smile ID,
Youverify, Prembly, Dojah) — BVN/NIN lookups require provider
accreditation; never scrape or store raw numbers.

## Configuration (backend env)
```
KYC_PROVIDER=http
KYC_PROVIDER_NAME=<vendor-slug>
KYC_PROVIDER_BASE_URL=https://<vendor-api>
KYC_PROVIDER_API_KEY=<secret, Render env only>
KYC_IDENTITY_PATH=/identity/verify
KYC_BUSINESS_PATH=/business/verify
KYC_AML_PATH=/aml/screen
```
The generic HTTP adapter POSTs JSON and expects
`{status, reference, name, name_match, dob_match, risk_level, result_code}`
(status: passed|failed|manual_review). If the vendor's shape differs,
put a thin proxy in front or add a vendor adapter implementing
`IdentityVerificationProvider`. Fail-closed: unconfigured/non-HTTPS/
timeout/bad response = `error`, never a pass.

## Sandbox (local/staging/tests only)
`KYC_PROVIDER=sandbox` (default). Deterministic: well-formed numbers
pass; all-same-digit fails; identity/CAC ending `9999` goes to manual
review; AML names containing sanction/terror = hit, pep = review,
plus `KYC_AML_BLOCKLIST`. **Refused in production** unless
`KYC_ALLOW_SANDBOX_IN_PRODUCTION=true` (staging only — never live).

## Before live
1. Sign provider DPA; confirm NDPA lawful basis + consent copy.
2. Sandbox-test BVN, NIN, CAC, TIN, AML hit/review/clear with vendor test data.
3. Set env in Render (names only in chat), deploy, run one real
   self-check on the owner's organizer account, verify audit rows.
4. Confirm per-check pricing and set attempt budget alerts.
