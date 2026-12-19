import type { ReactElement } from 'react';

export declare function normalizeOverview(raw: unknown): {
  totalTickets: number;
  upcomingTickets: number;
  pastTickets: number;
  checkedIn: number;
  upcomingEvents: Array<Record<string, unknown>>;
  recentTickets: Array<Record<string, unknown>>;
};
declare const UserDashboardPage: () => ReactElement;
export default UserDashboardPage;
