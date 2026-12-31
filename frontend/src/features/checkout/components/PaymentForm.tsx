import React, { useCallback, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { usePaystackPayment } from 'react-paystack';
import type { InitializePayment } from 'react-paystack/dist/types';
import { paystackConfig, isPaystackConfigured } from '../../payment/utils/paystackConfig';
import { flutterwaveConfig, isFlutterwaveConfigured } from '../../payment/utils/flutterwaveConfig';
import { openFlutterwaveCheckout } from '../../payment/utils/flutterwaveCheckout';

export type PaymentGateway = 'paystack' | 'flutterwave';

const paymentSchema = z.object({
  email: z.string().min(1, 'Email is required').email('Enter a valid email address'),
  gateway: z.enum(['paystack', 'flutterwave']),
});

interface PaymentFormProps {
  onSuccess: (response: any) => void;
  onError: (error: string) => void;
  isLoading: boolean;
  gateway?: PaymentGateway;
  amount: number;
  currency: string;
  email?: string;
  reference?: string;
  enableAccountCreation?: boolean;
  savedPaymentMethods?: string[];
  /**
   * Parent-owned initiation (server-created order -> gateway URL).
   * When set, submit calls this instead of opening a client gateway
   * popup, and gateway options are not gated on client public keys.
   */
  onSubmit?: (data: { email: string; gateway: PaymentGateway }) => void | Promise<void>;
  onGatewayChange?: (gateway: PaymentGateway) => void;
  onEmailChange?: (email: string) => void;
  disabled?: boolean;
  submitLabel?: string;
  beforeSubmit?: React.ReactNode;
}

interface PaymentInitiator {
  initiate: (data: { email: string; amount: number; currency: string; reference: string }) => void;
  isConfigured: () => boolean;
  label: string;
}

function buildPaymentInitiators(
  amount: number,
  currency: string,
  reference: string,
  onSuccess: (response: any) => void,
  announceError: (message: string) => void,
): Record<PaymentGateway, PaymentInitiator> {
  const initializePaystackPayment: InitializePayment = usePaystackPayment({
    publicKey: paystackConfig.publicKey,
    amount: Math.round(amount * 100),
    currency: currency as 'NGN' | 'USD' | 'GHS' | 'ZAR' | 'KES',
    reference,
  });

  return {
    paystack: {
      label: 'Pay with Paystack',
      isConfigured: isPaystackConfigured,
      initiate: ({ email }) => {
        if (!isPaystackConfigured()) {
          announceError('Paystack is not configured.');
          return;
        }
        initializePaystackPayment({
          onSuccess: (response: unknown) => onSuccess(response),
          onClose: () => announceError('Payment was closed.'),
          config: { email, amount: Math.round(amount * 100), currency, reference },
        });
      },
    },
    flutterwave: {
      label: 'Pay with Flutterwave',
      isConfigured: isFlutterwaveConfigured,
      initiate: ({ email }) => {
        if (!isFlutterwaveConfigured()) {
          announceError('Flutterwave is not configured.');
          return;
        }
        openFlutterwaveCheckout({
          public_key: flutterwaveConfig.publicKey,
          tx_ref: reference,
          amount,
          currency,
          payment_options: 'card',
          customer: { email },
          callback: (response: unknown) => onSuccess(response),
          onclose: () => announceError('Payment was closed.'),
        }).catch(() => announceError('Flutterwave checkout failed to load.'));
      },
    },
  };
}

const PaymentForm: React.FC<PaymentFormProps> = ({
  onSuccess,
  onError,
  isLoading,
  gateway: defaultGateway = 'paystack',
  amount,
  currency = 'NGN',
  email: defaultEmail,
  reference = 'eventiq-checkout',
  onSubmit: onSubmitProp,
  onGatewayChange,
  onEmailChange,
  disabled = false,
  submitLabel,
  beforeSubmit,
}) => {
  const [formError, setFormError] = useState<string | null>(null);
  const [errorAnnouncement, setErrorAnnouncement] = useState<string | null>(null);

  const announceError = useCallback((message: string) => {
    setFormError(message);
    setErrorAnnouncement(message);
    onError(message);
    setTimeout(() => setErrorAnnouncement(null), 1000);
  }, [onError]);

  const initiators = buildPaymentInitiators(
    amount,
    currency,
    reference,
    onSuccess,
    announceError,
  );

  const {
    register,
    handleSubmit,
    watch,
    trigger,
    formState: { errors },
  } = useForm<{ email: string; gateway: PaymentGateway }>({
    // Inline email error on blur, revalidated on change; the pay
    // button itself stays gated off until the email is valid.
    mode: 'onBlur',
    reValidateMode: 'onChange',
    resolver: zodResolver(paymentSchema),
    defaultValues: {
      email: defaultEmail ?? '',
      gateway: defaultGateway,
    },
  });
  const selectedGateway = watch('gateway') ?? defaultGateway;
  // Gate the pay button on the schema's email rule so an empty/invalid
  // email cannot be submitted (zod validation remains the backstop).
  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((watch('email') ?? '').trim());
  // A disabled pay button fires no click of its own, so the wrapper
  // around it catches the attempt and surfaces the inline email
  // error (aria-describedby/aria-invalid) with focus instead. This
  // also covers a parent-supplied invalid email, which is read-only
  // here and so never gets a blur/change of its own.
  const handleGatedSubmitAttempt = () => {
    if (isLoading || disabled || emailValid) return;
    void trigger('email', { shouldFocus: true });
  };

  const onFormSubmit = useCallback(
    (data: { email: string; gateway: PaymentGateway }) => {
      setFormError(null);
      if (onSubmitProp) {
        void onSubmitProp(data);
        return;
      }
      const initiator = initiators[data.gateway];
      if (!initiator.isConfigured()) {
        announceError(`${initiator.label} is not configured.`);
        return;
      }
      initiator.initiate({
        email: data.email,
        amount,
        currency,
        reference,
      });
    },
    [initiators, amount, currency, reference, announceError, onSubmitProp],
  );

  const initiator = initiators[selectedGateway];

  const buttonClass = {
    default:
      'min-h-[52px] w-full rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-3 text-[15px] font-semibold text-white shadow-sm transition hover:opacity-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
    loading:
      'min-h-[52px] w-full rounded-xl bg-slate-200 px-4 py-3 text-[15px] font-semibold text-slate-500 cursor-not-allowed disabled:pointer-events-none',
  };

  return (
    <form
      onSubmit={handleSubmit(onFormSubmit)}
      className="space-y-4"
      noValidate
    >
      <div className="space-y-3">
        <label
          htmlFor="payment-email"
          className="block text-sm font-medium text-slate-700"
        >
          Email address
        </label>
        <input
          id="payment-email"
          {...register('email', { onChange: (e) => onEmailChange?.(e.target.value) })}
          type="email"
          autoComplete="email"
          required
          className={`min-h-[48px] w-full rounded-xl border px-3.5 py-2.5 text-base text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
            errors.email ? 'border-red-500 focus:ring-red-500' : 'border-slate-300'
          }`}
          placeholder="you@example.com"
          aria-invalid={errors.email ? 'true' : 'false'}
          aria-describedby={errors.email ? 'email-error' : undefined}
          readOnly={Boolean(onSubmitProp)}
          disabled={isLoading}
        />
        {onSubmitProp && !errors.email && (
          <p className="text-xs text-slate-500">
            Your account email — receipts are sent here. Change it in Account settings.
          </p>
        )}
        {errors.email && (
          <p id="email-error" className="text-sm text-red-600" role="alert">
            {errors.email.message}
          </p>
        )}
      </div>

      <div className="space-y-3">
        <label
          htmlFor="payment-gateway"
          className="block text-sm font-medium text-slate-700"
        >
          Payment method
        </label>
        <div
          id="payment-gateway"
          role="radiogroup"
          aria-label="Payment gateway"
          className="grid grid-cols-2 gap-3"
        >
          {(['paystack', 'flutterwave'] as PaymentGateway[]).map((gw) => {
            const inc = initiators[gw];
            const checked = selectedGateway === gw;
            return (
              <label
                key={gw}
                className={`gateway-card gateway-card--${gw} flex min-h-[64px] cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 py-3 transition ${checked ? 'border-indigo-600 bg-indigo-50 ring-1 ring-indigo-600' : 'border-slate-200 bg-white hover:border-indigo-300'}`}
              >
                <input
                  type="radio"
                  value={gw}
                  {...register('gateway', { onChange: () => onGatewayChange?.(gw) })}
                  className="rounded text-indigo-600 focus:ring-indigo-500"
                  disabled={isLoading || disabled || (!onSubmitProp && !inc.isConfigured())}
                  aria-label={inc.label}
                />
                <span className="gateway-card__icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    {gw === 'paystack'
                      ? <path d="M3 6h18v12H3zM3 10h18M7 15h4" />
                      : <path d="M13 2 4 14h7l-1 8 10-13h-7z" />}
                  </svg>
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold capitalize text-slate-900">{gw}</span>
                  <span className="block text-xs text-slate-600">
                    {!onSubmitProp && !inc.isConfigured() ? 'Not configured' : 'Secure checkout'}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </div>

      {beforeSubmit}

      {/* Wrapper catches clicks on the gated (disabled) pay button
          so an invalid-email attempt shows the inline error. */}
      <div onClick={handleGatedSubmitAttempt}>
        <button
          type="submit"
          disabled={isLoading || disabled || !emailValid || (!onSubmitProp && !initiator?.isConfigured())}
          className={isLoading ? buttonClass.loading : buttonClass.default}
        >
          {isLoading ? 'Processing…' : submitLabel || (initiator ? initiator.label : 'Pay')}
        </button>
      </div>

      <div
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {errorAnnouncement}
      </div>

      {formError && (
        <p className="text-sm text-red-600" role="alert">
          {formError}
        </p>
      )}
    </form>
  );
};

export default PaymentForm;

