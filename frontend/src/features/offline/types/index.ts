/**
 * Unified offline sync protocol v2 — mirrors the backend contract
 * (OfflineSyncService / resources) exactly. Single definition site;
 * do not shadow OfflineSyncState elsewhere.
 */

export interface DeviceToken {
  readonly id: string;
  readonly provider: 'fcm' | 'apns' | 'offline';
  readonly deviceType: 'web' | 'ios' | 'android';
  readonly offlineEnabled: boolean;
  readonly lastSyncAt: string | null;
  readonly deviceName: string | null;
  readonly model: string | null;
  readonly appVersion: string | null;
  readonly osVersion: string | null;
  readonly locale: string | null;
  readonly timezone: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  /** Present only in the registration response, once, at issuance. */
  readonly deviceSecret?: string;
}

export interface OfflineEvent {
  readonly id: string;
  readonly name: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly timezone: string | null;
  readonly venueName: string | null;
  readonly venueAddress: string | null;
  readonly latitude: string | null;
  readonly longitude: string | null;
  readonly organizerName: string | null;
  readonly imageUrl: string | null;
  readonly status: string | null;
  readonly currency: string;
  readonly checkInOpensAt: string | null;
  readonly checkInClosesAt: string | null;
  readonly updatedAt: string | null;
}

export interface OfflineTier {
  readonly id: string;
  readonly eventId: string;
  readonly name: string | null;
  readonly price: string | null;
  readonly currency: string;
  readonly updatedAt: string | null;
}

export interface OfflineTicket {
  readonly id: string;
  /** IndexedDB index mirrors. */
  readonly ticket_code: string | null;
  readonly event_id: string;
  readonly updated_at: string | null;
  readonly eventId: string;
  readonly ticketTierId: string | null;
  /** Always null from the server: raw QR payloads never sync. */
  readonly qrCodeData: string | null;
  /** SHA-256 hex of the QR payload; scanned codes match by hash. */
  readonly qrCodeHash?: string | null;
  readonly qrCodeHashAlgorithm?: string;
  readonly orderId: string | null;
  readonly orderNumber: string | null;
  readonly orderDate: string | null;
  readonly attendeeName: string | null;
  readonly status: string;
  readonly refundStatus: string | null;
  readonly checkedInAt: string | null;
  /** Blocking fraud event on ticket/order: scanner must refuse. */
  readonly fraudHeld?: boolean;
  readonly qrCodeExpiresAt: string | null;
  readonly qrCodeScannedCount: number;
  readonly lastQrScanAt: string | null;
  readonly pricePaid: string | null;
  readonly currency: string;
  readonly paymentStatus: string | null;
  readonly barcodeType: 'qr';
  readonly updatedAt: string | null;
  readonly validUntil: string | null;
}

/** Wire payload inside the {data: ...} envelope. */
export interface OfflineSyncPayload {
  readonly protocolVersion: number;
  readonly serverTime: string;
  readonly lastSyncedAt: string;
  readonly syncVersion: number;
  readonly events: OfflineEvent[];
  readonly tiers: OfflineTier[];
  readonly tickets: OfflineTicket[];
  readonly deletedTicketIds: string[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly maxCacheAgeHours: number;
}

export interface OfflineSyncState {
  readonly tickets: OfflineTicket[];
  readonly events: OfflineEvent[];
  readonly tiers: OfflineTier[];
  readonly lastSyncedAt: string | null;
  readonly isSyncing: boolean;
  readonly syncError: string | null;
  readonly syncVersion: number;
  readonly serverTime: string | null;
  readonly deletedTicketIds: string[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  /** True when the cache is older than maxCacheAgeHours. */
  readonly isStale: boolean;
  /** PRD 322: corrupted cached rows were cleared; sync again to rebuild. */
  readonly cacheError?: string | null;
  /** PRD 322: auto-retry attempt in progress (0 = first try). */
  readonly syncRetryAttempt?: number;
}
