import { z } from 'zod';

/**
 * @typedef {Object} PricingWindow
 * @property {number} id
 * @property {number} event_id
 * @property {number} ticket_category_id
 * @property {string} window_name
 * @property {string} start_date_time - ISO 8601 with offset
 * @property {string} end_date_time - ISO 8601 with offset
 * @property {number} price - always > 0 (free windows are not supported)
 * @property {number|null} quantity_limit
 * @property {number} quantity_sold
 * @property {boolean} is_active
 * @property {boolean} is_currently_active
 * @property {number} priority
 * @property {string|null} [deleted_at]
 * @property {string} created_at
 * @property {string} updated_at
 */

/**
 * @typedef {Object} PricingWindowFormData
 * @property {number} ticket_category_id
 * @property {string} window_name
 * @property {string} start_date_time - ISO 8601 with offset
 * @property {string} end_date_time - ISO 8601 with offset
 * @property {number} price
 * @property {number|null} quantity_limit
 * @property {number} [priority]
 * @property {boolean} is_active
 */

/**
 * @typedef {Object} PricingPreviewData
 * @property {PricingWindow[]} windows
 * @property {Array<Object>} tiers - tiers annotated with effective_price/price_source by backend resolver
 * @property {*} [raw]
 */

export const pricingWindowSchema = z
  .object({
    ticket_category_id: z.number().int().positive('Ticket category is required'),
    window_name: z.string().min(1, 'Window name is required'),
    start_date_time: z.string().datetime({ offset: true }),
    end_date_time: z.string().datetime({ offset: true }),
    price: z
      .number()
      .positive('Price must be greater than 0 — free pricing windows are not supported'),
    quantity_limit: z.number().int().min(1).nullable().optional(),
    priority: z.number().int().min(0).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((data) => new Date(data.start_date_time) < new Date(data.end_date_time), {
    message: 'Start date must be before end date',
    path: ['start_date_time'],
  });
