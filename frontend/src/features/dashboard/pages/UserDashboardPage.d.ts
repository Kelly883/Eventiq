import type { ReactElement } from 'react';

export declare function normalizeOverview(raw: unknown): {
  totalTickets: number;
  upcomingTickets: number;
  pastTickets: number;
  checkedIn: number;
  upcomingEventsCount: number;
  pastEventsCount: number;
  totalSpent: number;
  currency: string;
  recommendations: Array<Record<string, unknown>>;
  upcomingEvents: Array<Record<string, unknown>>;
  recentTickets: Array<Record<string, unknown>>;
};
declare const UserDashboardPage: () => ReactElement;
export default UserDashboardPage;
