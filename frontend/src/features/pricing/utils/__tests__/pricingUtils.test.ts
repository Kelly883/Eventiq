import { describe, it, expect } from 'vitest';
import {
  buildWindowPayload,
  effectiveTierPrice,
  isoToLocalInput,
  localInputToIso,
  mapPricingErrors,
  validateWindowForm,
  windowStatus,
// @ts-expect-error plain JS utils
} from '../index';

describe('pricing datetime conversion', () => {
  it('converts datetime-local to ISO 8601 with an explicit offset, preserving the instant', () => {
    const iso = localInputToIso('2026-12-20T10:30');
    expect(iso).toMatch(/^2026-12-20T10:30:00[+-]\d{2}:\d{2}$/);
    // Same instant as the local wall-clock interpretation.
    expect(new Date(iso).getTime()).toBe(new Date('2026-12-20T10:30').getTime());
  });

  it('round-trips API ISO (any offset) back to the same local input value', () => {
    const local = '2027-01-15T08:45';
    expect(isoToLocalInput(localInputToIso(local))).toBe(local);
    // A UTC instant displays shifted into local time, and converting the
    // displayed value back yields the original instant.
    const utc = '2027-01-15T08:45:00.000Z';
    const displayed = isoToLocalInput(utc);
    expect(new Date(localInputToIso(displayed)).getTime()).toBe(new Date(utc).getTime());
  });

  it('returns null/empty for missing or invalid values', () => {
    expect(localInputToIso('')).toBeNull();
    expect(localInputToIso('not-a-date')).toBeNull();
    expect(isoToLocalInput(null)).toBe('');
    expect(isoToLocalInput('junk')).toBe('');
  });

  it('buildWindowPayload sends offset datetimes and numeric fields', () => {
    const payload = buildWindowPayload({
      window_name: ' Early Bird ',
      ticket_category_id: '7',
      start_date_time: '2026-12-20T10:00',
      end_date_time: '2026-12-25T10:00',
      price: '2500',
      quantity_limit: '',
      priority: '3',
      is_active: true,
    });
    expect(payload.window_name).toBe('Early Bird');
    expect(payload.ticket_category_id).toBe(7);
    expect(payload.price).toBe(2500);
    expect(payload.quantity_limit).toBeNull();
    expect(payload.priority).toBe(3);
    expect(payload.start_date_time).toMatch(/[+-]\d{2}:\d{2}$/);
    expect(payload.end_date_time).toMatch(/[+-]\d{2}:\d{2}$/);
  });
});

describe('mapPricingErrors (Laravel 422)', () => {
  it('maps field errors onto form fields without raw JSON', () => {
    const err = {
      response: {
        status: 422,
        data: {
          message: 'The given data was invalid.',
          errors: {
            price: ['The price must be greater than 0.'],
            end_date_time: ['The end date time must be a date after start date time.'],
          },
        },
      },
    };
    const { fieldErrors, message } = mapPricingErrors(err);
    expect(fieldErrors.price).toBe('The price must be greater than 0.');
    expect(fieldErrors.end_date_time).toMatch(/after start/);
    expect(message).toBe('The price must be greater than 0.');
    expect(message).not.toContain('{');
  });

  it('falls back to the response message when there are no field errors', () => {
    const { fieldErrors, message } = mapPricingErrors({
      response: { status: 422, data: { message: 'Window overlaps an existing window.' } },
    });
    expect(fieldErrors).toEqual({});
    expect(message).toBe('Window overlaps an existing window.');
  });
});

describe('validateWindowForm', () => {
  const valid = {
    window_name: 'Flash Sale',
    ticket_category_id: '7',
    start_date_time: '2026-12-20T10:00',
    end_date_time: '2026-12-25T10:00',
    price: '2500',
    quantity_limit: '',
    priority: '1',
    is_active: true,
  };

  it('accepts a valid form', () => {
    expect(validateWindowForm(valid)).toEqual({});
  });

  it('rejects free (zero) and negative window prices', () => {
    expect(validateWindowForm({ ...valid, price: '0' }).price).toMatch(/greater than 0/);
    expect(validateWindowForm({ ...valid, price: '-5' }).price).toMatch(/greater than 0/);
  });

  it('rejects end before start and bad quantity/priority', () => {
    const errors = validateWindowForm({
      ...valid,
      end_date_time: '2026-12-19T10:00',
      quantity_limit: '0',
      priority: '-1',
    });
    expect(errors.end_date_time).toMatch(/before end date/);
    expect(errors.quantity_limit).toBeTruthy();
    expect(errors.priority).toBeTruthy();
  });
});

describe('windowStatus', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const base = {
    is_active: true,
    is_currently_active: false,
    start_date_time: '2026-12-20T00:00:00Z',
    end_date_time: '2026-12-21T00:00:00Z',
    quantity_limit: null,
    quantity_sold: 0,
  };

  it('derives live/scheduled/ended/inactive/sold-out from API fields', () => {
    expect(windowStatus({ ...base, is_currently_active: true }, now).label).toBe('Live now');
    expect(
      windowStatus({ ...base, start_date_time: '2026-12-22T00:00:00Z' }, now).label,
    ).toBe('Scheduled');
    expect(
      windowStatus({ ...base, end_date_time: '2026-12-19T00:00:00Z' }, now).label,
    ).toBe('Ended');
    expect(windowStatus({ ...base, is_active: false, is_currently_active: true }, now).label).toBe(
      'Inactive',
    );
    expect(
      windowStatus({ ...base, is_currently_active: true, quantity_limit: 10, quantity_sold: 10 }, now)
        .label,
    ).toBe('Sold out');
  });
});

describe('effectiveTierPrice precedence', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  const tier = {
    id: 7,
    name: 'Regular',
    price: 5000,
    early_bird_price: 4000,
    early_bird_end_date: '2026-12-25T00:00:00Z',
  };
  const liveWindow = {
    id: 1,
    ticket_category_id: 7,
    window_name: 'Flash',
    price: 3000,
    is_active: true,
    is_currently_active: true,
    start_date_time: '2026-12-20T00:00:00Z',
    end_date_time: '2026-12-21T00:00:00Z',
    priority: 1,
  };

  it('live window beats early-bird and base', () => {
    const result = effectiveTierPrice(tier, [liveWindow], now);
    expect(result).toMatchObject({ price: 3000, source: 'window' });
    expect(result.window.window_name).toBe('Flash');
  });

  it('early-bird beats base when no window is live', () => {
    const inactive = { ...liveWindow, is_active: false, is_currently_active: false };
    expect(effectiveTierPrice(tier, [inactive], now)).toMatchObject({
      price: 4000,
      source: 'early_bird',
    });
  });

  it('base price applies after early-bird ends', () => {
    const later = new Date('2026-12-26T12:00:00Z');
    expect(effectiveTierPrice(tier, [], later)).toMatchObject({ price: 5000, source: 'base' });
  });

  it('higher priority wins among overlapping live windows', () => {
    const higher = { ...liveWindow, id: 2, window_name: 'VIP Flash', price: 2000, priority: 5 };
    const result = effectiveTierPrice(tier, [liveWindow, higher], now);
    expect(result.price).toBe(2000);
    expect(result.window.window_name).toBe('VIP Flash');
  });
});

describe('step195 validateWindowForm overlap + event end', () => {
  const valid = {
    window_name: 'Flash Sale', ticket_category_id: '7',
    start_date_time: '2026-12-20T10:00', end_date_time: '2026-12-25T10:00',
    price: '2500', quantity_limit: '', priority: '1', is_active: true,
  };
  const existing = [{
    id: 1, ticket_category_id: 7, is_active: true, deleted_at: null,
    start_date_time: '2026-12-22T10:00:00Z', end_date_time: '2026-12-27T10:00:00Z',
    window_name: 'Early',
  }];

  it('rejects overlap with an active window for the same tier', () => {
    const errors = (validateWindowForm as any)(valid, { existingWindows: existing });
    expect(errors.start_date_time).toMatch(/overlap/i);
  });

  it('allows editing the same window and inactive forms', () => {
    expect((validateWindowForm as any)(valid,
      { existingWindows: existing, editingId: 1 })).toEqual({});
    expect((validateWindowForm as any)({ ...valid, is_active: false },
      { existingWindows: existing })).toEqual({});
  });

  it('rejects end after the event ends', () => {
    const errors = (validateWindowForm as any)(valid,
      { eventEnd: '2026-12-24T10:00:00' });
    expect(errors.end_date_time).toMatch(/before the event ends/i);
  });
});
