/**
 * Minimal Flutterwave Standard (v3) checkout loader.
 *
 * Replaces the `flutterwave-react-v3` package, whose dependency tree pinned
 * axios 0.21.4 (multiple high-severity advisories) even though the package
 * never imports axios at runtime. The official integration is just the
 * hosted script at https://checkout.flutterwave.com/v3.js, which exposes a
 * global `FlutterwaveCheckout(config)` function; the CSP in vercel.json
 * already allows that origin for script-src/frame-src.
 */

export interface FlutterwaveCheckoutConfig {
  public_key: string;
  tx_ref: string;
  amount: number;
  currency: string;
  payment_options?: string;
  customer: { email: string; phone_number?: string; name?: string };
  customizations?: { title?: string; description?: string; logo?: string };
  callback: (response: unknown) => void;
  onclose?: () => void;
}

type FlutterwaveCheckoutFn = (config: FlutterwaveCheckoutConfig) => void;

declare global {
  interface Window {
    FlutterwaveCheckout?: FlutterwaveCheckoutFn;
  }
}

const SCRIPT_SRC = 'https://checkout.flutterwave.com/v3.js';

let scriptPromise: Promise<FlutterwaveCheckoutFn> | null = null;

function loadFlutterwaveScript(): Promise<FlutterwaveCheckoutFn> {
  if (typeof window !== 'undefined' && window.FlutterwaveCheckout) {
    return Promise.resolve(window.FlutterwaveCheckout);
  }
  if (!scriptPromise) {
    scriptPromise = new Promise<FlutterwaveCheckoutFn>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SCRIPT_SRC;
      script.async = true;
      script.onload = () => {
        if (window.FlutterwaveCheckout) {
          resolve(window.FlutterwaveCheckout);
        } else {
          scriptPromise = null;
          reject(new Error('Flutterwave checkout script loaded without FlutterwaveCheckout'));
        }
      };
      script.onerror = () => {
        // Allow a later attempt to retry instead of caching the failure.
        scriptPromise = null;
        script.remove();
        reject(new Error('Failed to load Flutterwave checkout script'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

/**
 * Opens the Flutterwave checkout modal. Rejects if the hosted script cannot
 * be loaded so callers can surface an error instead of silently doing
 * nothing.
 */
export async function openFlutterwaveCheckout(
  config: FlutterwaveCheckoutConfig,
): Promise<void> {
  const checkout = await loadFlutterwaveScript();
  checkout(config);
}

/**
 * Hides the Flutterwave checkout iframe after a completed payment (same
 * behaviour as the removed package's closePaymentModal helper).
 */
export function closeFlutterwaveModal(): void {
  document.getElementsByName('checkout').forEach((item) => {
    item.setAttribute(
      'style',
      'position:fixed;top:0;left:0;z-index:-1;border:none;opacity:0;pointer-events:none;width:100%;height:100%;',
    );
    item.setAttribute('id', 'flwpugpaidid');
    item.setAttribute('src', 'https://checkout.flutterwave.com/?');
    document.body.style.overflow = '';
  });
}
