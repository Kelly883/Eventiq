/**
 * Pricing utilities: timezone-correct datetime conversion, Laravel 422
 * error mapping, client-side form validation and price/status display.
 *
 * Datetime contract: the form collects `datetime-local` values (wall-clock
 * time in the organizer's timezone, no offset). The API receives ISO 8601
 * with an explicit offset, and API datetimes are displayed in local time.
 */

const pad = (n) => String(n).padStart(2, '0');

/** Format a Date as ISO 8601 with the local offset, e.g. 2026-12-20T10:00:00+01:00. */
export function formatIsoWithOffset(date) {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

/**
 * Convert a `datetime-local` input value (interpreted as local wall time)
 * to ISO 8601 with offset for the API. Returns null for empty/invalid input.
 */
export function localInputToIso(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return formatIsoWithOffset(date);
}

/**
 * Convert an API datetime (ISO 8601, any offset) to a `datetime-local`
 * input value in the organizer's local timezone.
 */
export function isoToLocalInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/** Human-readable local datetime for display; '—' when missing/invalid. */
export function formatLocalDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatDateRange(start, end) {
  return `${formatLocalDateTime(start)} → ${formatLocalDateTime(end)}`;
}

export function formatPrice(value, currency = 'NGN') {
  const amount = Number(value);
  if (value == null || value === '' || Number.isNaN(amount)) return '—';
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency,
      maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString()}`;
  }
}

/**
 * Display status for a pricing window, from the API fields
 * is_active / is_currently_active / start_date_time / end_date_time and
 * the quantity cap. Returns { key, label }.
 */
export function windowStatus(win, now = new Date()) {
  if (!win) return { key: 'unknown', label: 'Unknown' };
  if (win.deleted_at) return { key: 'deleted', label: 'Deleted' };
  if (!win.is_active) return { key: 'inactive', label: 'Inactive' };
  const limit = win.quantity_limit != null ? Number(win.quantity_limit) : null;
  const sold = Number(win.quantity_sold ?? 0);
  if (limit != null && limit > 0 && sold >= limit) {
    return { key: 'sold_out', label: 'Sold out' };
  }
  if (win.is_currently_active) return { key: 'live', label: 'Live now' };
  const start = win.start_date_time ? new Date(win.start_date_time) : null;
  const end = win.end_date_time ? new Date(win.end_date_time) : null;
  if (start && !Number.isNaN(start.getTime()) && now < start) {
    return { key: 'scheduled', label: 'Scheduled' };
  }
  if (end && !Number.isNaN(end.getTime()) && now > end) {
    return { key: 'ended', label: 'Ended' };
  }
  // is_active and inside the range but the API did not flag it current
  // (e.g. older payload) — treat as live rather than guessing.
  return { key: 'live', label: 'Live now' };
}

/** Tier display name for a window (relation object or lookup in tiers). */
export function windowTierName(win, tiers = []) {
  const relation = win?.ticket_category || win?.ticketCategory || win?.tier;
  if (relation?.name) return relation.name;
  const tier = tiers.find((t) => String(t.id) === String(win?.ticket_category_id));
  return tier?.name || (win?.ticket_category_id ? `Tier #${win.ticket_category_id}` : 'All tiers');
}

const FORM_FIELDS = [
  'window_name',
  'ticket_category_id',
  'start_date_time',
  'end_date_time',
  'price',
  'quantity_limit',
  'priority',
  'is_active',
];

/**
 * Map a Laravel 422 response onto pricing form fields. Returns
 * { fieldErrors, message } — message is the first human-readable error,
 * never raw JSON.
 */
export function mapPricingErrors(err) {
  const apiErrors = err?.response?.data?.errors;
  const fieldErrors = {};
  let firstMessage = null;

  if (apiErrors && typeof apiErrors === 'object') {
    for (const [key, messages] of Object.entries(apiErrors)) {
      const message = Array.isArray(messages) ? messages[0] : String(messages);
      if (!message) continue;
      if (!firstMessage) firstMessage = message;
      // Tolerate prefixed keys such as "pricing_window.price".
      const field = key.split('.').pop();
      if (FORM_FIELDS.includes(field)) fieldErrors[field] = message;
    }
  }

  return {
    fieldErrors,
    message: firstMessage || err?.response?.data?.message || null,
  };
}

/**
 * Client-side validation mirroring the API contract. Price must be > 0:
 * free pricing windows are not supported (consistent with ticketing).
 * Returns a fieldErrors object (empty when valid).
 */
export function validateWindowForm(form, { existingWindows = [], editingId = null, eventEnd = null } = {}) {
  const errors = {};
  if (!form.window_name?.trim()) errors.window_name = 'Window name is required';
  else if (form.window_name.trim().length > 100) {
    errors.window_name = 'Window name must be 100 characters or less';
  }
  if (!form.ticket_category_id) errors.ticket_category_id = 'Select a ticket tier';
  if (!form.start_date_time) errors.start_date_time = 'Start date and time are required';
  if (!form.end_date_time) errors.end_date_time = 'End date and time are required';
  if (
    form.start_date_time &&
    form.end_date_time &&
    !(new Date(form.start_date_time) < new Date(form.end_date_time))
  ) {
    errors.end_date_time = 'Start date must be before end date';
  }
  const price = Number(form.price);
  if (form.price === '' || form.price == null || Number.isNaN(price)) {
    errors.price = 'Price is required';
  } else if (price <= 0) {
    errors.price = 'Price must be greater than 0 — free pricing windows are not supported';
  }
  if (form.quantity_limit !== '' && form.quantity_limit != null) {
    const limit = Number(form.quantity_limit);
    if (limit < 1) {
      errors.quantity_limit = 'Quantity limit must be greater than 0';
    } else if (!Number.isInteger(limit)) {
      errors.quantity_limit = 'Quantity limit must be a whole number';
    }
  }
  if (form.priority !== '' && form.priority != null) {
    const priority = Number(form.priority);
    if (!Number.isInteger(priority) || priority < 0) {
      errors.priority = 'Priority must be a whole number of 0 or more';
    }
  }
  // Step 195: mirror the server overlap rule client-side so the
  // organizer sees it before submit (server still enforces + 422s).
  // Only active windows for the same tier can overlap; editing a
  // window never overlaps itself.
  const start = form.start_date_time ? new Date(form.start_date_time) : null;
  const end = form.end_date_time ? new Date(form.end_date_time) : null;
  if (form.is_active && start && end && !errors.end_date_time) {
    const clash = existingWindows.find((win) =>
      win.is_active && !win.deleted_at
      && String(win.ticket_category_id) === String(form.ticket_category_id)
      && String(win.id) !== String(editingId)
      && new Date(win.start_date_time) < end
      && start < new Date(win.end_date_time));
    if (clash) {
      errors.start_date_time =
        `This window overlaps with an existing window ("${clash.window_name || clash.id}") for this tier`;
    }
  }
  if (eventEnd && end && end > new Date(eventEnd)) {
    errors.end_date_time = 'Window must end before the event ends';
  }
  return errors;
}

/** Build the API payload from form state (datetimes → ISO 8601 with offset). */
export function buildWindowPayload(form) {
  const payload = {
    window_name: form.window_name.trim(),
    ticket_category_id: Number(form.ticket_category_id),
    start_date_time: localInputToIso(form.start_date_time),
    end_date_time: localInputToIso(form.end_date_time),
    price: Number(form.price),
    quantity_limit:
      form.quantity_limit === '' || form.quantity_limit == null
        ? null
        : Number(form.quantity_limit),
    is_active: !!form.is_active,
  };
  if (form.priority !== '' && form.priority != null) {
    payload.priority = Number(form.priority);
  }
  return payload;
}

/** Form state for editing an existing API window. */
export function windowToForm(win) {
  return {
    window_name: win.window_name || '',
    ticket_category_id: win.ticket_category_id != null ? String(win.ticket_category_id) : '',
    start_date_time: isoToLocalInput(win.start_date_time),
    end_date_time: isoToLocalInput(win.end_date_time),
    price: win.price != null ? String(win.price) : '',
    quantity_limit: win.quantity_limit != null ? String(win.quantity_limit) : '',
    priority: win.priority != null ? String(win.priority) : '',
    is_active: !!win.is_active,
  };
}

/**
 * Effective price for a tier right now, mirroring the checkout contract:
 * an active, currently-active pricing window wins over the early-bird
 * price, which wins over the base tier price. Used to explain precedence
 * in the preview when the preview endpoint does not supply a source.
 * Returns { price, source: 'window'|'early_bird'|'base', window }.
 */
export function effectiveTierPrice(tier, windows = [], now = new Date()) {
  const tierWindows = windows.filter(
    (w) => String(w.ticket_category_id) === String(tier.id) && !w.deleted_at,
  );
  const live = tierWindows
    .filter((w) => windowStatus(w, now).key === 'live')
    .sort((a, b) => Number(b.priority ?? 0) - Number(a.priority ?? 0));
  if (live.length > 0) {
    return { price: Number(live[0].price), source: 'window', window: live[0] };
  }
  const earlyBirdEnd = tier.early_bird_end_date ? new Date(tier.early_bird_end_date) : null;
  if (
    tier.early_bird_price != null &&
    Number(tier.early_bird_price) > 0 &&
    Number(tier.early_bird_price) < Number(tier.price) &&
    // Backend contract: early bird needs an end date and applies only
    // before it (EffectivePricingService); no end date = not active.
    earlyBirdEnd && !Number.isNaN(earlyBirdEnd.getTime()) && now < earlyBirdEnd
  ) {
    return { price: Number(tier.early_bird_price), source: 'early_bird', window: null };
  }
  return { price: Number(tier.price), source: 'base', window: null };
}

export const PRICE_SOURCE_LABELS = {
  window: 'Pricing window',
  early_bird: 'Early bird',
  base: 'Base price',
};

/**
 * Timeline data for pricing windows (step 223): valid windows sorted by
 * start, with position/width percentages across the window+event span
 * and isActive/daysUntilStart/daysUntilEnd/percentageComplete derived
 * from `now`. Invalid or deleted windows are excluded, never plotted
 * at a guessed position.
 */
export function buildTimelineData(windows = [], eventDate = null, now = new Date()) {
  const valid = (Array.isArray(windows) ? windows : []).filter((w) => w && typeof w === 'object' && !w.deleted_at
    && !Number.isNaN(new Date(w.start_date_time).getTime())
    && !Number.isNaN(new Date(w.end_date_time).getTime()))
    .sort((a, b) => new Date(a.start_date_time) - new Date(b.start_date_time));
  if (!valid.length) return { items: [], min: null, max: null, eventPct: null };
  const eventTime = eventDate ? new Date(eventDate).getTime() : NaN;
  const starts = valid.map((w) => new Date(w.start_date_time).getTime());
  const ends = valid.map((w) => new Date(w.end_date_time).getTime());
  const min = Math.min(...starts, ...(Number.isFinite(eventTime) ? [eventTime] : []));
  const max = Math.max(...ends, ...(Number.isFinite(eventTime) ? [eventTime] : []));
  const span = Math.max(1, max - min);
  const pct = (t) => ((t - min) / span) * 100;
  const DAY = 24 * 60 * 60 * 1000;
  const items = valid.map((win) => {
    const start = new Date(win.start_date_time).getTime();
    const end = new Date(win.end_date_time).getTime();
    const leftPct = pct(start);
    return {
      window: win,
      status: windowStatus(win, now),
      leftPct,
      widthPct: Math.max(2, pct(end) - leftPct),
      isActive: Boolean(win.is_active) && now.getTime() >= start && now.getTime() <= end,
      daysUntilStart: Math.ceil((start - now.getTime()) / DAY),
      daysUntilEnd: Math.ceil((end - now.getTime()) / DAY),
      percentageComplete: Math.min(100, Math.max(0,
        ((now.getTime() - start) / Math.max(1, end - start)) * 100)),
    };
  });
  return { items, min, max, eventPct: Number.isFinite(eventTime) ? pct(eventTime) : null };
}
