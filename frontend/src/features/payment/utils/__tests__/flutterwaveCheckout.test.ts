import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Fresh module per test: the loader caches its script promise at module level.
let openFlutterwaveCheckout: typeof import('../flutterwaveCheckout').openFlutterwaveCheckout;
let closeFlutterwaveModal: typeof import('../flutterwaveCheckout').closeFlutterwaveModal;

beforeEach(async () => {
  vi.resetModules();
  ({ openFlutterwaveCheckout, closeFlutterwaveModal } = await import('../flutterwaveCheckout'));
});

const config = {
  public_key: 'FLWPUBK_TEST',
  tx_ref: 'ref-1',
  amount: 1000,
  currency: 'NGN',
  customer: { email: 'buyer@example.com' },
  callback: vi.fn(),
};

afterEach(() => {
  delete window.FlutterwaveCheckout;
  document.head.innerHTML = '';
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('openFlutterwaveCheckout', () => {
  it('uses the already-loaded global without injecting a script', async () => {
    const checkout = vi.fn();
    window.FlutterwaveCheckout = checkout;

    await openFlutterwaveCheckout(config);

    expect(checkout).toHaveBeenCalledWith(config);
    expect(document.head.querySelector('script')).toBeNull();
  });

  it('injects the hosted v3 script once and opens checkout on load', async () => {
    const checkout = vi.fn();
    const promise = openFlutterwaveCheckout(config);

    const script = document.head.querySelector('script');
    expect(script?.src).toBe('https://checkout.flutterwave.com/v3.js');

    window.FlutterwaveCheckout = checkout;
    script?.dispatchEvent(new Event('load'));
    await promise;

    expect(checkout).toHaveBeenCalledWith(config);
  });

  it('rejects when the hosted script fails to load', async () => {
    const promise = openFlutterwaveCheckout(config);
    const script = document.head.querySelector('script');
    script?.dispatchEvent(new Event('error'));

    await expect(promise).rejects.toThrow('Failed to load Flutterwave checkout script');
  });
});

describe('closeFlutterwaveModal', () => {
  it('hides the checkout iframe', () => {
    const frame = document.createElement('iframe');
    frame.setAttribute('name', 'checkout');
    document.body.appendChild(frame);

    closeFlutterwaveModal();

    expect(frame.getAttribute('id')).toBe('flwpugpaidid');
    expect(frame.style.opacity).toBe('0');
  });
});
