/**
 * Map Laravel 422 errors from PUT /organizer/events/:id/ticketing onto
 * TicketTierManagementPage field errors (`<field>-<index>`), returning the
 * first message for the toast — never raw JSON.
 * Backend keys: ticketTiers.<i>.<field> (tiers.<i>.<field> tolerated).
 */
const FIELD_MAP = {
  name: 'name',
  description: 'description',
  benefits_description: 'description',
  price: 'price',
  quantity: 'quantity',
  max_per_customer: 'max_per_customer',
  min_purchase: 'min_purchase',
  max_purchase: 'max_purchase',
  early_bird_price: 'early_bird_price',
  early_bird_end_date: 'early_bird_end_date',
  sales_start_date: 'sales_start_date',
  sales_end_date: 'sales_end_date',
  tier_image_url: 'tier_image_url',
  is_active: 'is_active',
  status: 'status',
};

export function mapTicketingErrors(err) {
  const apiErrors = err?.response?.data?.errors;
  const fieldErrors = {};
  let firstMessage = null;

  if (apiErrors && typeof apiErrors === 'object') {
    for (const [key, messages] of Object.entries(apiErrors)) {
      const message = Array.isArray(messages) ? messages[0] : String(messages);
      if (!message) continue;
      if (!firstMessage) firstMessage = message;
      const match = key.match(/^(?:ticketTiers|tiers|ticket_tiers)\.(\d+)\.(\w+)$/);
      if (match && FIELD_MAP[match[2]]) {
        fieldErrors[`${FIELD_MAP[match[2]]}-${match[1]}`] = message;
      }
    }
  }

  return {
    fieldErrors,
    message: firstMessage || err?.response?.data?.message || null,
  };
}

export const MAX_TICKET_TIERS = 10;

/**
 * Client-side tier validation mirroring UpdateTicketTiersRequest
 * (step 222). Returns `<field>-<index>` errors; empty object = valid.
 * Free tiers are unsupported: price must be at least 0.01.
 */
export function validateTicketTiers(tiers = []) {
  const errors = {};
  tiers.forEach((t, i) => {
    if (!t.name?.trim()) errors[`name-${i}`] = 'Name is required';
    if (t.description && t.description.length > 2000) errors[`description-${i}`] = 'Max 2000 characters';
    if (t.price === '' || t.price == null || !(Number(t.price) >= 0.01)) {
      errors[`price-${i}`] = 'Price must be greater than 0 (free tiers are not supported)';
    }
    if (!t.id && (t.quantity === '' || t.quantity == null || !(Number(t.quantity) >= 1))) {
      errors[`quantity-${i}`] = 'Quantity ≥ 1 required for a new tier';
    }
    const earlyBird = t.early_bird_price === '' || t.early_bird_price == null
      ? null : Number(t.early_bird_price);
    if (earlyBird !== null) {
      if (!(earlyBird > 0)) errors[`early_bird_price-${i}`] = 'Early bird price must be greater than 0';
      else if (Number(t.price) > 0 && earlyBird >= Number(t.price)) {
        errors[`early_bird_price-${i}`] = 'Early bird price must be less than the regular price';
      }
      if (!t.early_bird_end_date) {
        errors[`early_bird_end_date-${i}`] = 'Early bird end date is required with an early bird price';
      }
    }
    if (t.sales_start_date && t.sales_end_date
      && !(new Date(t.sales_start_date) < new Date(t.sales_end_date))) {
      errors[`sales_end_date-${i}`] = 'Sales end must be after sales start';
    }
    if (t.early_bird_end_date && t.sales_end_date
      && !(new Date(t.early_bird_end_date) < new Date(t.sales_end_date))) {
      errors[`early_bird_end_date-${i}`] = 'Early bird end date must be before sales end date';
    }
    // Step 333: mirror the backend min/max purchase rules — without
    // this, min > max only failed as a server 422 after submit.
    const minPurchase = t.min_purchase === '' || t.min_purchase == null ? null : Number(t.min_purchase);
    const maxPurchase = t.max_purchase === '' || t.max_purchase == null ? null : Number(t.max_purchase);
    if (minPurchase !== null && (!Number.isInteger(minPurchase) || minPurchase < 1)) {
      errors[`min_purchase-${i}`] = 'Min purchase must be a whole number of at least 1';
    }
    if (maxPurchase !== null && (!Number.isInteger(maxPurchase) || maxPurchase < 1)) {
      errors[`max_purchase-${i}`] = 'Max purchase must be a whole number of at least 1';
    } else if (minPurchase !== null && maxPurchase !== null && maxPurchase < minPurchase) {
      errors[`max_purchase-${i}`] = 'Max purchase must be at least min purchase';
    }
    if (t.max_per_customer !== '' && t.max_per_customer != null) {
      const max = Number(t.max_per_customer);
      if (!Number.isInteger(max) || max < 1) {
        errors[`max_per_customer-${i}`] = 'Max per customer must be a whole number of at least 1';
      }
    }
    if (t.tier_image_url && !/^https?:\/\//i.test(t.tier_image_url)) {
      errors[`tier_image_url-${i}`] = 'Tier image URL must start with http:// or https://';
    }
  });
  return errors;
}
