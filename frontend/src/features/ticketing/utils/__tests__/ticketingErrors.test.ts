import { describe, it, expect, vi } from 'vitest';
// @ts-expect-error plain JS util
import { mapTicketingErrors, MAX_TICKET_TIERS } from '../ticketingErrors';

vi.mock('../../../../lib/api', () => ({
  api: { put: vi.fn(async () => ({ data: { ok: true } })), get: vi.fn() },
}));

describe('mapTicketingErrors', () => {
  it('maps ticketTiers 422 keys to field errors, first message for toast', () => {
    const err = {
      response: {
        status: 422,
        data: {
          message: 'The given data was invalid.',
          errors: {
            'ticketTiers.0.quantity': ['Quantity cannot be less than 20 already sold.'],
            'ticketTiers.1.name': ['Name required.'],
            ticketTiers: ['Too many tiers.'],
          },
        },
      },
    };
    const { fieldErrors, message } = mapTicketingErrors(err);
    expect(fieldErrors).toEqual({
      'quantity-0': 'Quantity cannot be less than 20 already sold.',
      'name-1': 'Name required.',
    });
    expect(message).toBe('Quantity cannot be less than 20 already sold.');
  });

  it('tier limit matches backend max:10', () => {
    expect(MAX_TICKET_TIERS).toBe(10);
  });
});

describe('ticketingService payload round-trip', () => {
  it('preserves purchase limits and omits quantity for existing tiers', async () => {
    const { api } = await import('../../../../lib/api');
    // @ts-expect-error plain JS service
    const { ticketingService } = await import('../../services/ticketingService');
    await ticketingService.updateTicketTiers(
      7,
      [{
        id: 3, name: 'VIP', description: 'Lounge', price: '5000', quantity: '50',
        max_per_customer: 4, min_purchase: 2, max_purchase: 6, sold_count: 5,
      }, {
        name: 'New', description: 'N', price: '100', quantity: '10',
        max_per_customer: null, min_purchase: 1, max_purchase: null,
      }],
      { confirmDeleteSoldTiers: true },
    );
    const put = (api as unknown as { put: ReturnType<typeof vi.fn> }).put;
    const [url, payload] = put.mock.calls[0];
    expect(url).toBe('/organizer/events/7/ticketing');
    expect(payload.confirm_delete_sold_tiers).toBe(true);
    expect(payload.tiers[0]).toMatchObject({
      description: 'Lounge', benefits_description: 'Lounge',
      max_per_customer: 4, min_purchase: 2, max_purchase: 6,
    });
    expect(payload.tiers[0]).not.toHaveProperty('quantity');
    expect(payload.tiers[1].quantity).toBe(10);
  });
});
