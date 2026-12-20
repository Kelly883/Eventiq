export type PushNotificationPermissionStatus = 'granted' | 'denied' | 'default';

/**
 * Mirrors PushNotificationDeviceResource: the raw token/hash/secret
 * are never serialized by the backend, so they are not in this type.
 */
export interface PushNotificationDevice {
  readonly id: string;
  readonly provider: string | null;
  readonly deviceType: string | null;
  readonly offlineEnabled: boolean;
  readonly lastSyncAt: string | null;
  readonly deviceName: string | null;
  readonly model: string | null;
  readonly appVersion: string | null;
  readonly osVersion: string | null;
  readonly locale: string | null;
  readonly timezone: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PushNotificationTemplate {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly title: string;
  readonly body: string;
  readonly variables: string[];
  readonly isActive: boolean;
  readonly priority: number | null;
  readonly badge: number | null;
  readonly sound: string | null;
  readonly clickAction: string | null;
  readonly collapseKey: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DeliveryPreferences {
  readonly pushNotificationsEnabled: boolean;
  readonly pushOrderConfirmation: boolean;
  readonly pushEventReminder: boolean;
  readonly pushCheckinAlert: boolean;
  readonly pushPromotionalOffers: boolean;
}

export interface PushNotificationHistory {
  readonly id: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly templateId: string | null;
  readonly title: string;
  readonly body: string;
  readonly data: Record<string, unknown>;
  readonly status: string;
  readonly sentAt: string | null;
  readonly deliveredAt: string | null;
  readonly openedAt: string | null;
  readonly errorMessage: string | null;
  readonly gatewayResponse: Record<string, unknown> | null;
  readonly createdAt: string;
}
