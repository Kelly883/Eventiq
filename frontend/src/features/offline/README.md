# Offline (frontend)

This feature is being bootstrapped as **mobile-first offline infrastructure**:

- Local persistence for queued operations
- Retry scheduling
- Sync client for reconciliation with backend OfflineSync
- Types for queueable domain operations

See `hooks/`, `services/`, `storage/`, `types/` (to be populated).


## Encryption at rest

IndexedDB records (ticket cache, queued check-ins, metadata incl. device
token) are AES-GCM-256 encrypted with a non-extractable WebCrypto device
key (`services/offlineCrypto.ts`). Only `id`/`event_id`/`updated_at`
index mirrors stay plaintext on ticket rows. Legacy plaintext rows are
migrated on read. Limits: this does not protect against XSS or an
unlocked compromised device (any origin script can decrypt); WebCrypto
needs a secure context — on plain http the store falls back to plaintext
with a console warning; if the key store is evicted, encrypted rows are
dropped and the cache re-syncs. Queue/history are no longer persisted to
localStorage (plaintext ticket codes); the queue lives in encrypted
IndexedDB and is restored on the check-in dashboard.
