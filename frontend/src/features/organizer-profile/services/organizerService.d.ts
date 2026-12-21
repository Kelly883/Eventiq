export interface OrganizerProfileSettings {
  organizerId: number;
  isPublic: boolean;
  emailPublic: boolean;
  phonePublic: boolean;
  hideSocialLinks: boolean;
  hideBrandingColors: boolean;
  notificationPreferences: { ticketSales: boolean };
  totalEventsCreated: number;
  totalTicketsSold: number;
}

export declare const organizerService: {
  getProfile: () => Promise<Record<string, unknown>>;
  updateProfile: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  getProfileSettings: () => Promise<OrganizerProfileSettings>;
  updateProfileSettings: (
    payload: Partial<Omit<OrganizerProfileSettings, 'organizerId' | 'totalEventsCreated' | 'totalTicketsSold'>>,
  ) => Promise<OrganizerProfileSettings>;
  getPublicEvents: (
    organizerId: number | string,
    status?: 'upcoming' | 'past',
    offset?: number,
    limit?: number,
    filters?: { category?: string; from?: string; to?: string },
  ) => Promise<{ events: Record<string, unknown>[]; total: number; limit: number; offset: number }>;
  followOrganizer: (organizerId: number | string) => Promise<{ isFollowing: boolean; followerCount: number }>;
  unfollowOrganizer: (organizerId: number | string) => Promise<{ isFollowing: boolean; followerCount: number }>;
  contactOrganizer: (
    organizerId: number | string,
    payload: { subject: string; message: string },
  ) => Promise<{ message: string }>;
  uploadAvatar: (file: File) => Promise<string | null>;
  deleteProfile: (confirmation: string) => Promise<{ message: string; data: { deleted: boolean; organizerId: number } }>;
  getProfileAuditLog: () => Promise<Record<string, unknown>[]>;
};

export declare function organizerApiError(err: unknown, fallback: string): string;

export default organizerService;
