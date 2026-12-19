export declare const NOTIFICATIONS_CHANGED_EVENT: string;
export declare function notifyNotificationsChanged(): void;
export declare function safeInternalPath(url: unknown): string | null;
export declare function fetchNotifications(opts?: {
  page?: number;
  perPage?: number;
  unreadOnly?: boolean;
}): Promise<{
  items: Array<Record<string, unknown>>;
  unreadCount: number;
  currentPage: number;
  lastPage: number;
  total: number;
}>;
export declare function fetchUnreadCount(): Promise<number>;
export declare function markNotificationRead(id: string | number): Promise<void>;
export declare function markAllNotificationsRead(): Promise<void>;
