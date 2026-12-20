import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../lib/api', () => ({
  api: { post: vi.fn() },
}));

import { api } from '../../../../lib/api';
import { addToWallet } from '../ticketDeliveryService';

const mockPost = vi.mocked(api.post);

describe('addToWallet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // jsdom navigation guard
    Object.defineProperty(window, 'location', {
      value: { href: '' },
      writable: true,
    });
  });

  it('routes through shared api instance (bearer interceptor), not raw fetch', async () => {
    mockPost.mockResolvedValue({ data: { data: { passUrl: 'https://example.com/p.pkpass' } } } as never);
    const url = await addToWallet({ ticketId: 'tick 1' });
    expect(mockPost).toHaveBeenCalledWith('/tickets/tick%201/wallet-pass', {}, undefined);
    expect(url).toBe('https://example.com/p.pkpass');
  });

  it('surfaces server error message', async () => {
    mockPost.mockRejectedValue({ response: { status: 401, data: { error: 'Unauthenticated' } } });
    await expect(addToWallet({ ticketId: 1 })).rejects.toThrow('Unauthenticated');
  });
});
