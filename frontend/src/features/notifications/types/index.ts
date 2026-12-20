export interface InboxNotification {
  readonly id: string | number;
  readonly title?: string;
  readonly body?: string;
  readonly url?: string | null;
  readonly read_at?: string | null;
  readonly created_at?: string;
  readonly [key: string]: unknown;
}
export interface NotificationListResult {
  items: InboxNotification[];
  unreadCount: number;
  currentPage: number;
  lastPage: number;
  total: number;
}
