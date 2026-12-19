import React, { useState } from 'react';
import { flutterwaveConfig, isFlutterwaveConfigured } from '../utils/flutterwaveConfig';
import { openFlutterwaveCheckout, closeFlutterwaveModal } from '../utils/flutterwaveCheckout';

/**
 * Triggers the Flutterwave inline popup. Amount is expected as a whole
 * number in the major currency unit (e.g. naira for NGN).
 */
export default function FlutterwaveCheckoutButton({ email, amount, reference, onSuccess }) {
  const [loadError, setLoadError] = useState(false);

  if (!isFlutterwaveConfigured()) {
    return <button type="button" disabled title="VITE_FLUTTERWAVE_PUBLIC_KEY is not set">Pay with Flutterwave</button>;
  }

  const handleFlutterPayment = () => {
    setLoadError(false);
    openFlutterwaveCheckout({
      public_key: flutterwaveConfig.publicKey,
      tx_ref: reference,
      amount,
      currency: flutterwaveConfig.currency,
      payment_options: 'card,mobilemoney,ussd',
      customer: { email },
      callback: (response) => {
        onSuccess?.(response);
        closeFlutterwaveModal();
      },
      onclose: () => {},
    }).catch(() => setLoadError(true));
  };

  return (
    <>
      <button type="button" onClick={handleFlutterPayment}>
        Pay with Flutterwave
      </button>
      {loadError && (
        <p role="alert">Flutterwave checkout failed to load. Please try again.</p>
      )}
    </>
  );
}
