import { describe, it, expect } from 'vitest';
import { mapEventFormErrors, eventStatusLabel } from '../eventFormErrors';

describe('mapEventFormErrors', () => {
  it('maps snake_case and tier errors onto form fields', () => {
    const err = {
      response: {
        data: {
          message: 'The given data was invalid.',
          errors: {
            capacity: ['Capacity is required.'],
            start_datetime: ['Start date and time are required.'],
            venue_name: ['Venue name is too long.'],
            'ticket_tiers.1.quantity': ['Quantity must be at least 0.'],
            'ticket_tiers.0.name': ['Tier name required.'],
          },
        },
      },
    };
    const { fieldErrors, message } = mapEventFormErrors(err);
    expect(fieldErrors).toEqual({
      capacity: 'Capacity is required.',
      startDate: 'Start date and time are required.',
      venueName: 'Venue name is too long.',
      'tierQuantity-1': 'Quantity must be at least 0.',
      'tierName-0': 'Tier name required.',
    });
    expect(message).toBe('Capacity is required.');
  });

  it('falls back to response message when no field errors', () => {
    expect(mapEventFormErrors({ response: { data: { message: 'Boom' } } }))
      .toEqual({ fieldErrors: {}, message: 'Boom' });
    expect(mapEventFormErrors(new Error('network')))
      .toEqual({ fieldErrors: {}, message: null });
  });
});

describe('eventStatusLabel', () => {
  const now = new Date('2026-12-17T12:00:00Z');

  it('labels by raw status first', () => {
    expect(eventStatusLabel({ raw_status: 'draft' }, now)).toBe('Draft');
    expect(eventStatusLabel({ raw_status: 'cancelled' }, now)).toBe('Cancelled');
    expect(eventStatusLabel({ status: 'past' }, now)).toBe('Past');
    expect(eventStatusLabel({ raw_status: 'flagged' }, now)).toBe('Flagged');
  });

  it('distinguishes upcoming, live, and ended published events', () => {
    expect(eventStatusLabel({
      raw_status: 'published', status: 'live',
      start_datetime: '2026-12-20T10:00:00Z', end_datetime: '2026-12-20T12:00:00Z',
    }, now)).toBe('Upcoming');
    expect(eventStatusLabel({
      raw_status: 'published', status: 'live',
      start_datetime: '2026-12-17T11:00:00Z', end_datetime: '2026-12-17T13:00:00Z',
    }, now)).toBe('Live now');
    expect(eventStatusLabel({
      raw_status: 'published', status: 'live',
      start_datetime: '2026-12-16T11:00:00Z', end_datetime: '2026-12-16T13:00:00Z',
    }, now)).toBe('Past');
  });
});
