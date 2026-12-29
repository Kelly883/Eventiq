import { z } from 'zod';

const hexColorRegex = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;

// Public profile links must be https (server enforces the same):
// no http downgrade, javascript:/data:, or embedded credentials.
const httpsUrl = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Must be a valid https URL');

// Avatars live on platform storage only (uploaded via
// upload-avatar): a bare avatars/… path, a /storage/avatars/…
// path, or an https URL whose path is an avatars/… object. The
// server additionally pins the host and the owner's id segment.
const ownStorageAvatarUrl = z.string().refine((value) => {
  if (value.includes('..')) return false;
  const path = value.startsWith('https://')
    ? (() => { try { return new URL(value).pathname; } catch { return ''; } })()
    : value;
  return /^\/?(?:storage\/)?avatars\/[A-Za-z0-9-]+\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:jpg|jpeg|png|webp)$/i.test(path);
}, 'Avatar must be an uploaded image on this platform');

const normalizeSocialLinks = z.object({
  twitter: httpsUrl.optional().or(z.literal('')).nullable(),
  instagram: httpsUrl.optional().or(z.literal('')).nullable(),
  linkedin: httpsUrl.optional().or(z.literal('')).nullable(),
  youtube: httpsUrl.optional().or(z.literal('')).nullable(),
}).transform((val) => {
  if (!val || typeof val !== 'object') return val;
  const cleaned: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(val)) {
    if (value === '' || value === undefined || value === null) {
      cleaned[key] = null;
    } else {
      cleaned[key] = value;
    }
  }
  return cleaned;
});

export const SocialLinksSchema = z.object({
  twitter: httpsUrl.optional().or(z.literal('')).nullable(),
  instagram: httpsUrl.optional().or(z.literal('')).nullable(),
  linkedin: httpsUrl.optional().or(z.literal('')).nullable(),
  youtube: httpsUrl.optional().or(z.literal('')).nullable(),
});

export const BrandingColorsSchema = z.object({
  primaryColor: z.string().regex(hexColorRegex, 'Invalid hex color').optional().nullable(),
  accentColor: z.string().regex(hexColorRegex, 'Invalid hex color').optional().nullable(),
}).transform((val) => {
  if (!val || typeof val !== 'object') return val;
  const cleaned: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(val)) {
    if (value && typeof value === 'string') {
      cleaned[key] = value.toLowerCase().replace(/(^#[0-9a-f]{3})(?![0-9a-f])/i, (_, short) => {
        return '#' + short[1] + short[1] + short[2] + short[2] + short[3] + short[3];
      });
    } else {
      cleaned[key] = value ?? null;
    }
  }
  return cleaned;
});

export const NotificationPreferencesSchema = z.object({
  ticketSales: z.boolean(),
  eventReminders: z.boolean(),
  platformUpdates: z.boolean(),
});

export const OrganizerUpdateSchema = z.object({
  displayName: z.string().min(1, 'Display name is required'),
  bio: z.string().max(500, 'Bio must be at most 500 characters').optional().nullable(),
  avatarUrl: ownStorageAvatarUrl.optional().nullable().or(z.literal('')),
  email: z.string().email().optional().nullable().or(z.literal('')),
  phone: z.string().optional().nullable().or(z.literal('')),
  website: httpsUrl.optional().nullable().or(z.literal('')),
  socialLinks: SocialLinksSchema.optional().nullable(),
  brandingColors: BrandingColorsSchema.optional().nullable(),
  timezone: z.string().optional().nullable().or(z.literal('')),
  currency: z.string().length(3).optional().nullable().or(z.literal('')),
  country: z.string().length(2).optional().nullable().or(z.literal('')),
  verificationStatus: z.string().optional().nullable().or(z.literal('')),
  paymentDefault: z.string().optional().nullable().or(z.literal('')),
  commissionRate: z.number().min(0).max(100).optional().nullable(),
  isPublic: z.boolean().optional(),
  emailPublic: z.boolean().optional(),
  phonePublic: z.boolean().optional(),
  hideSocialLinks: z.boolean().optional(),
  hideBrandingColors: z.boolean().optional(),
  notificationPreferences: NotificationPreferencesSchema.optional().nullable(),
});

export const AvatarUploadSchema = z
  .instanceof(File, { message: 'File is required' })
  .refine(
    (file) => file.type.startsWith('image/'),
    'File must be an image'
  )
  .refine(
    (file) => file.size <= 5 * 1024 * 1024,
    'File size must be at most 5MB'
  );

export type OrganizerUpdateInput = z.infer<typeof OrganizerUpdateSchema>;
export type AvatarUploadInput = z.infer<typeof AvatarUploadSchema>;
