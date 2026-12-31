import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { useCartContext } from '../context/CartContext';
import { CheckoutSkeleton } from '../components/Skeletons';
import OrderSummary from '../components/OrderSummary';
import PaymentForm from '../components/PaymentForm';
import { checkoutService } from '../services/checkoutService';
import SavedPaymentMethodCard from '../../payment/components/SavedPaymentMethodCard';
import {
  chargeResponseFromError,
  isChargeableMethod,
  listPaymentMethods,
  paymentApiError,
  submitChargeAction,
} from '../../payment/services/savedMethodCharge';
import {
  groupCartByEvent,
  singleCartEventId,
  detectPriceChanges,
  formatMoney,
  getOrCreateIdempotencyKey,
  clearIdempotencyKey,
  recordPendingCheckout,
  normalizeOrder,
  cartItemQuantity,
  cartItemTierId,
  cartItemTierName,
  cartItemTitle,
  cartItemUnitPrice,
} from '../utils/checkoutFlow';
import { isAllowedGatewayUrl, isSafeHttpsUrl } from '../../../lib/externalUrl';
import '../../../styles/shared-pages.css';

const ACTION_COPY = {
  send_otp: { label: 'One-time code (OTP)', hint: 'Enter the code your bank sent you.', inputMode: 'numeric', autoComplete: 'one-time-code' },
  send_pin: { label: 'Card PIN', hint: 'Enter your card PIN to authorize this charge.', inputMode: 'numeric', autoComplete: 'off', type: 'password' },
  send_phone: { label: 'Phone number', hint: 'Enter the phone number linked to this card.', inputMode: 'tel', autoComplete: 'tel' },
  send_birthday: { label: 'Date of birth', hint: 'Enter your date of birth (YYYY-MM-DD).', type: 'date' },
};

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 120000;

const CheckoutPage = () => {
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { cart, clearCart } = useCartContext();
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  // Billing identity is the account identity: the backend charges and
  // emails $user->email and accepts no name/email override, so step 2
  // shows these read-only instead of collecting values it discards.
  const billingDetails = { fullName: user?.name || '', email: user?.email || '' };

  // Server verification (prices/total/currency the charge will use).
  const [verify, setVerify] = useState(null);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyError, setVerifyError] = useState(null);
  const [confirmedPriceSignature, setConfirmedPriceSignature] = useState(null);

  // Saved-method state. selection: 'new' or a payment-method id.
  const [methods, setMethods] = useState([]);
  const [methodsLoading, setMethodsLoading] = useState(true);
  const [methodsError, setMethodsError] = useState(null);
  const [selection, setSelection] = useState('new');
  const [gateway, setGateway] = useState('paystack');
  const [saveConsent, setSaveConsent] = useState(false);

  // Pending / unknown payment state. While either is set, paying again
  // is disabled: the only paths are status checks (polling + manual)
  // or the bank action below — never abandon-and-repay.
  const [pendingCharge, setPendingCharge] = useState(null); // {paymentId, orderId, action, message}
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [actionValue, setActionValue] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [orderResponse, setOrderResponse] = useState(null); // items/total/currency from order response
  // PRD 258 fraud outcomes: high-risk 403 blocks payment with a
  // support path; medium-risk requiresAdditionalVerification lets
  // payment proceed (Paystack/Flutterwave) with tickets held for
  // review — it must not disable paying (Kelechi's medium-hold rule).
  const [fraudBlocked, setFraudBlocked] = useState(false);
  const [verificationNotice, setVerificationNotice] = useState(false);

  const submittingRef = useRef(false);
  const pollStartedRef = useRef(null);
  const cartRef = useRef(cart);
  cartRef.current = cart;

  const groups = useMemo(() => groupCartByEvent(cart), [cart]);
  const mixedEvents = groups.length > 1;
  const eventId = useMemo(() => singleCartEventId(cart), [cart]);
  const priceChanges = useMemo(() => detectPriceChanges(cart, verify), [cart, verify]);
  const priceSignature = useMemo(
    () => JSON.stringify({
      changes: priceChanges.map((c) => [c.ticketTierId, c.serverPrice, c.serverCurrency]),
      total: verify?.total ?? null,
      currency: verify?.currency ?? null,
    }),
    [priceChanges, verify],
  );
  const priceChangeConfirmed = priceChanges.length === 0 || confirmedPriceSignature === priceSignature;
  const invalidItems = verify?.items.filter((i) => !i.valid) || [];
  const displayCurrency = verify?.currency || cart.find((item) => item.currency)?.currency || null;
  const localTotal = cart.reduce(
    (sum, item) => sum + (cartItemUnitPrice(item) || 0) * cartItemQuantity(item),
    0,
  );
  const displayTotal = verify ? verify.total : localTotal;

  useEffect(() => {
    if (cart.length === 0 && !pendingCharge) {
      setError('Your cart is empty');
      const redirectTimer = setTimeout(() => navigate('/cart', { replace: true }), 1500);
      return () => clearTimeout(redirectTimer);
    }
    setInitialLoading(false);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.length, navigate]);

  const verifySeqRef = useRef(0);
  const runVerify = useCallback(async () => {
    const seq = ++verifySeqRef.current;
    if (cartRef.current.length === 0) return null;
    setVerifyLoading(true);
    setVerifyError(null);
    try {
      const result = await checkoutService.verifyCart(cartRef.current);
      if (seq !== verifySeqRef.current) return result; // stale cart verify
      setVerify(result);
      if (!result) {
        setVerifyError('We could not confirm prices with the server. Please retry before paying.');
      } else if (!result.valid) {
        setVerifyError('Your cart has changed. Some items are unavailable — review your cart before paying.');
      }
      return result;
    } catch (err) {
      if (seq !== verifySeqRef.current) return null;
      if (err?.response?.status === 401) {
        // Mid-checkout expiry: keep the cart, send the buyer to login
        // and back to /checkout afterwards.
        setSessionExpired(true);
        setVerifyError('Your session expired. Your cart is saved — sign in to continue checkout.');
      } else if (err?.code === 'ECONNABORTED' || /timeout/i.test(err?.message || '')) {
        setVerifyError('Request timed out. Please retry before paying.');
      } else {
        setVerifyError('We could not confirm prices with the server. Please retry before paying.');
      }
      return null;
    } finally {
      if (seq === verifySeqRef.current) setVerifyLoading(false);
    }
  }, []);

  const cartSignature = JSON.stringify(cart.map((i) => [cartItemTierId(i), cartItemQuantity(i)]));
  const prevCartSignatureRef = useRef(cartSignature);
  useEffect(() => {
    if (prevCartSignatureRef.current !== cartSignature) {
      prevCartSignatureRef.current = cartSignature;
      setFraudBlocked(false);
    }
  }, [cartSignature]);

  useEffect(() => {
    if (cart.length > 0) void runVerify();
    // Re-verify when the cart contents change, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(cart.map((i) => [cartItemTierId(i), cartItemQuantity(i)]))]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await listPaymentMethods();
        if (cancelled) return;
        setMethods(list);
        const preferred = list.find((m) => m.isDefault && isChargeableMethod(m))
          ?? list.find(isChargeableMethod);
        if (preferred) setSelection(preferred.id);
      } catch (err) {
        if (!cancelled) setMethodsError(paymentApiError(err, 'Could not load saved payment methods.'));
      } finally {
        if (!cancelled) setMethodsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const succeed = useCallback(async (orderId) => {
    // Saved-method (or polled) success: clear cart + idempotency key so
    // the next purchase starts fresh.
    await clearCart();
    // replace: browser Back from confirmation must not return to a
    // paid checkout (PRD 257); cart/idempotency already cleared above.
    navigate(`/order/${encodeURIComponent(orderId)}/confirmation`, { replace: true });
  }, [clearCart, navigate]);

  const handleChargeResult = useCallback((result) => {
    if (!result) return false;
    if (result.requires_additional_verification || result.requiresAdditionalVerification) {
      setVerificationNotice(true);
    }
    if (result.order_id || result.items || result.total_amount != null || result.total != null) {
      setOrderResponse(normalizeOrder({
        id: result.order_id ?? result.id,
        status: result.charge_status ?? result.status,
        total_amount: result.total_amount ?? result.total,
        currency: result.currency,
        items: result.items,
        tickets: result.tickets,
      }));
    }
    if (result.charge_status === 'success' || result.status === 'completed') {
      void succeed(result.order_id);
      return true;
    }
    if (result.requires_action || result.charge_status === 'pending' || result.charge_status === 'requires_action') {
      setUnknownOutcome(false);
      setPollTimedOut(false);
      pollStartedRef.current = Date.now();
      setPendingCharge({
        paymentId: result.payment_id ?? null,
        orderId: result.order_id ?? null,
        action: result.action ?? { type: 'pending' },
        message: result.message,
      });
      setActionValue('');
      setActionError(null);
      return true;
    }
    if (result.charge_status === 'failed' || result.status === 'failed') {
      // Confirmed terminal failure (decline): rotate the key so
      // the next attempt is fresh, not a replay of the dead order.
      clearIdempotencyKey();
      setPendingCharge(null);
      setUnknownOutcome(false);
      setError(result.message || 'Your saved payment method was declined. Try another method.');
      return true;
    }
    return false;
  }, [succeed]);

  // Poll the order while a payment is pending (saved-method pending,
  // open_url bank authorization, or a resumed idempotent order).
  const checkOrderStatus = useCallback(async (orderId) => {
    if (!orderId) return null;
    try {
      const body = await checkoutService.getOrder(orderId);
      const order = normalizeOrder(body);
      if (!order) return null;
      setOrderResponse(order);
      if (order.normalizedStatus === 'success') {
        await succeed(order.id);
      } else if (order.normalizedStatus === 'failed') {
        // Confirmed terminal failure: rotate the key for the retry.
        clearIdempotencyKey();
        setPendingCharge(null);
        setUnknownOutcome(false);
        setError('That payment did not complete. You can try paying again — you have not been charged for this order.');
      }
      return order;
    } catch {
      return null; // transient: polling/manual check will retry
    }
  }, [succeed]);

  useEffect(() => {
    if (!pendingCharge?.orderId || pollTimedOut) return undefined;
    if (!pollStartedRef.current) pollStartedRef.current = Date.now();
    const interval = window.setInterval(() => {
      if (Date.now() - pollStartedRef.current > POLL_TIMEOUT_MS) {
        setPollTimedOut(true);
        window.clearInterval(interval);
        return;
      }
      void checkOrderStatus(pendingCharge.orderId);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [pendingCharge?.orderId, pollTimedOut, checkOrderStatus]);

  const handleSubmit = async (gatewayOverride) => {
    if (submittingRef.current || pendingCharge) return; // double-click guard
    submittingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      if (cart.length === 0) {
        setError('Your cart is empty');
        return;
      }
      if (mixedEvents || eventId == null) {
        setError('Checkout is one event at a time. Go back to your cart and remove tickets for the other event(s).');
        return;
      }
      // Re-verify immediately before charging: never charge a price the
      // buyer has not seen/confirmed.
      const freshVerify = await runVerify();
      if (!freshVerify) return;
      if (!freshVerify.valid) {
        setError('Your cart has changed. Some items are unavailable — review your cart before paying.');
        return;
      }
      const freshChanges = detectPriceChanges(cart, freshVerify);
      const freshSignature = JSON.stringify({
        changes: freshChanges.map((c) => [c.ticketTierId, c.serverPrice, c.serverCurrency]),
        total: freshVerify.total,
        currency: freshVerify.currency,
      });
      if (freshChanges.length > 0 && confirmedPriceSignature !== freshSignature) {
        setError('Prices have changed. Please review and confirm the new total before paying.');
        return;
      }

      const paymentMethod = selection === 'new'
        ? null
        : methods.find((m) => m.id === selection && isChargeableMethod(m)) ?? null;
      if (selection !== 'new' && !paymentMethod) {
        setError('That saved payment method can no longer be charged. Choose another way to pay.');
        return;
      }

      // Stable per-attempt key: retries/double-clicks/reloads reuse it.
      const data = await checkoutService.createPaymentIntent({
        eventId,
        items: cart.map((item) => ({
          ticket_tier_id: cartItemTierId(item),
          quantity: cartItemQuantity(item),
        })),
        gateway: gatewayOverride || gateway,
        paymentMethod,
        savePaymentMethod: saveConsent,
        idempotencyKey: getOrCreateIdempotencyKey(cart),
      });

      if (paymentMethod) {
        if (!handleChargeResult(data)) {
          // Unknown saved-method outcome: do not repay. Poll/check.
          setUnknownOutcome(true);
          if (data?.order_id) {
            recordPendingCheckout(data.order_id, cart);
            pollStartedRef.current = Date.now();
            setPendingCharge({ paymentId: data.payment_id ?? null, orderId: data.order_id, action: { type: 'pending' }, message: data.message });
          }
          setError(data?.message || 'Payment is being confirmed. Do not pay again — check the status below.');
        }
        return;
      }

      const orderId = data?.order_id;
      if (orderId) {
        // Finding #84: bind the eventual cart clear to this attempt.
        recordPendingCheckout(orderId, cart);
      }
      if (!orderId) {
        setUnknownOutcome(true);
        setError('We could not confirm whether your order was created. Do not pay again yet — use the safe check below.');
        return;
      }
      setOrderResponse(normalizeOrder({
        id: orderId,
        status: data.status ?? 'pending',
        total_amount: data.total_amount ?? data.total,
        currency: data.currency,
        items: data.items,
        tickets: data.tickets,
      }));
      if (data?.requires_additional_verification || data?.requiresAdditionalVerification) {
        setVerificationNotice(true);
      }
      const gatewayUrl = data?.gateway_data?.authorization_url || data?.gateway_data?.link;
      if (gatewayUrl && isAllowedGatewayUrl(gatewayUrl)) {
        window.location.assign(gatewayUrl);
        return;
      }
      if (gatewayUrl) {
        // Untrusted payment link (non-https or non-gateway host): never
        // navigate to it. The order exists, so poll it like an
        // idempotent replay instead of inviting a second payment.
        setError('The payment link returned could not be verified, so we did not open it. Do not pay again — check this order status below.');
      }
      // Idempotent replay of an existing order (no fresh gateway URL):
      // resume by polling that order instead of creating a second one.
      pollStartedRef.current = Date.now();
      setPollTimedOut(false);
      setPendingCharge({
        paymentId: data.payment_id ?? null,
        orderId,
        action: { type: 'pending' },
        message: 'This checkout was already started. We are checking that order — do not pay again.',
      });
      void checkOrderStatus(orderId);
    } catch (err) {
      const charge = chargeResponseFromError(err);
      if (charge && handleChargeResult(charge)) return;
      const status = err?.response?.status;
      if (status === 403) {
        // PRD 302: a plain 403 from payment creation is the fraud/security
        // block (reason/message may be absent); show the security copy
        // with the support link, never the raw server message.
        setFraudBlocked(true);
        setError(null);
      } else if (status === 400 || status === 422) {
        setError('Invalid cart or prices have changed. Please review your cart and try again.');
      } else if (status === 429) {
        setError('Too many payment attempts. Please wait a moment and try again.');
      } else if (status === 401) {
        // Mid-checkout expiry: cart + idempotency key are preserved;
        // login returns to /checkout.
        setSessionExpired(true);
        try { sessionStorage.setItem('session-expired-return', '/checkout'); } catch { /* ignore */ }
        setError('Your session expired before payment completed. Your cart is saved — sign in to continue. You have not been charged by this attempt.');
      } else if (!err?.response || status >= 500) {
        // Outcome unknown (network/5xx): the order may exist. Keep the
        // same idempotency key and offer a safe same-reference check.
        setUnknownOutcome(true);
        setError(
          err?.code === 'ECONNABORTED' || /timeout/i.test(err?.message || '')
            ? 'Request timed out while submitting payment, so we cannot tell yet whether it went through. Do not pay again with a new attempt — use the safe check below; it reuses the same reference and cannot double-charge.'
            : 'Payment processing failed. We lost contact while submitting payment, so we cannot tell yet whether it went through. Do not pay again with a new attempt — use the safe check below; it reuses the same reference and cannot double-charge.',
        );
      } else {
        setError(paymentApiError(err, 'Failed to process checkout. Please try again.'));
      }
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  const handleActionSubmit = async () => {
    if (!pendingCharge) return;
    const type = pendingCharge.action?.type ?? 'pending';
    setActionSubmitting(true);
    setActionError(null);
    try {
      if (type === 'open_url' || !pendingCharge.paymentId) {
        const order = await checkOrderStatus(pendingCharge.orderId);
        if (order?.normalizedStatus === 'pending') {
          setActionError('Still confirming with your bank. This page checks automatically — do not pay again.');
        }
        return;
      }
      const result = await submitChargeAction(pendingCharge.paymentId, {
        action_type: type,
        ...(type === 'pending' ? {} : { value: actionValue.trim() }),
      });
      handleChargeResult(result);
    } catch (err) {
      const charge = chargeResponseFromError(err);
      if (charge && handleChargeResult(charge)) return;
      if (err?.response?.status === 401) {
        setSessionExpired(true);
        setActionError('Your session expired. Sign in again, then check this order — do not pay again.');
      } else {
        setActionError(paymentApiError(err, 'Could not complete that step. Please try again.'));
      }
    } finally {
      // PIN/OTP/phone/birthday must not linger in state after submit,
      // success or failure — re-entry is required for another attempt.
      setActionValue('');
      setActionSubmitting(false);
    }
  };

  const handleManualCheck = async () => {
    setPollTimedOut(false);
    pollStartedRef.current = Date.now();
    if (pendingCharge?.orderId) {
      await checkOrderStatus(pendingCharge.orderId);
    } else if (unknownOutcome) {
      // No order id known: resubmitting with the SAME idempotency key
      // is the safe check — backend returns/resumes the same order.
      setUnknownOutcome(false);
      await handleSubmit();
    }
  };

  if (initialLoading) return <CheckoutSkeleton />;

  if (error && cart.length === 0 && !pendingCharge) {
    return (
      <div className="spa-page checkout-page">
        <div className="spa-container" style={{ maxWidth: 600 }}>
          <div className="spa-card spa-card--padded spa-empty">
            <span aria-hidden="true" className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-500">
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
                <path d="M13 5v2" /><path d="M13 17v2" /><path d="M13 11v2" />
              </svg>
            </span>
            <h1 className="spa-empty__title">Your cart is empty</h1>
            <p className="spa-empty__text">Add tickets for an event first, then come back to check out.</p>
            <button onClick={() => navigate('/events')} className="spa-btn spa-btn--gradient">
              Browse Events
            </button>
          </div>
        </div>
      </div>
    );
  }

  const actionType = pendingCharge?.action?.type;
  const actionCopy = ACTION_COPY[actionType];
  const payDisabled =
    loading || methodsLoading || verifyLoading || mixedEvents || eventId == null ||
    !verify || !verify.valid || !priceChangeConfirmed || Boolean(pendingCharge) || unknownOutcome || fraudBlocked;

  const summaryItems = cart.map((item, index) => {
    const line = verify?.items.find((i) => String(i.ticketTierId) === String(cartItemTierId(item)));
    return {
      id: String(item.id ?? `${cartItemTierId(item)}-${index}`),
      ticketTierId: String(cartItemTierId(item) ?? ''),
      quantity: cartItemQuantity(item),
      unitPrice: line?.unitPrice ?? cartItemUnitPrice(item) ?? 0,
      lineTotal: line?.lineTotal ?? null,
      tierName: cartItemTierName(item) || cartItemTitle(item),
      eventTitle: cartItemTitle(item),
      note: line && !line.valid ? line.reason || 'unavailable' : undefined,
    };
  });
  const summarySubtotal = summaryItems.reduce((s, i) => s + (i.lineTotal ?? i.quantity * i.unitPrice), 0);
  const renderSummary = (compact = false) => (
    <div style={{ marginBottom: 20 }}>
      <OrderSummary
        compact={compact}
        items={summaryItems}
        subtotal={summarySubtotal}
        fees={0}
        total={displayTotal}
        currency={displayCurrency}
        isLoading={verifyLoading && !verify}
        footer={
          <>
            {!verify && <p style={{ fontSize: 13, color: '#475569' }}>Estimated — server total confirmed before payment.</p>}
            {orderResponse?.total != null && (
              <p style={{ fontSize: 13, color: '#475569' }}>
                Order total from server: {formatMoney(orderResponse.total, orderResponse.currency || displayCurrency)}
              </p>
            )}
          </>
        }
      />
    </div>
  );

  const priceChangeNotice = priceChanges.length > 0 && (
    <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
      <strong>Prices have changed since you added these tickets.</strong>
      <ul style={{ margin: '8px 0', paddingLeft: 18 }}>
        {priceChanges.map((change) => (
          <li key={String(change.ticketTierId)}>
            {change.eventTitle}{change.tierName ? ` — ${change.tierName}` : ''}:{' '}
            {formatMoney(change.cartPrice, change.cartCurrency || displayCurrency)} →{' '}
            {formatMoney(change.serverPrice, change.serverCurrency || displayCurrency)} each
          </li>
        ))}
      </ul>
      <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14 }}>
        <input
          type="checkbox"
          checked={priceChangeConfirmed}
          onChange={(e) => setConfirmedPriceSignature(e.target.checked ? priceSignature : null)}
          style={{ marginTop: 3 }}
        />
        <span>I confirm the new total of {formatMoney(displayTotal, displayCurrency)}.</span>
      </label>
    </div>
  );

  return (
    <div className="spa-page checkout-page">
      <div className="spa-container" style={{ maxWidth: 640 }}>
        <div className="spa-page__header">
          <div className="checkout-header">
            <div>
              <h1 className="spa-page__title">Checkout</h1>
              <p className="checkout-header__trust">
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
                Secure checkout · total confirmed before you pay
              </p>
            </div>
            {step !== 3 && (
              <div className="checkout-header__total" aria-label={`Total ${formatMoney(displayTotal, displayCurrency)}`}>
                <span>Total due</span>
                <strong>{formatMoney(displayTotal, displayCurrency)}</strong>
              </div>
            )}
          </div>
          <ol className="checkout-stepper" aria-label="Checkout progress">
            {['Summary', 'Details', 'Payment'].map((label, i) => {
              const n = i + 1;
              const state = n === step ? 'is-current' : n < step ? 'is-done' : '';
              return (
                <li key={label} className={state} aria-current={n === step ? 'step' : undefined}>
                  <span className="checkout-stepper__dot" aria-hidden="true">{n < step ? '✓' : n}</span>
                  <span>{label}</span>
                </li>
              );
            })}
          </ol>
          <p className="sr-only">Step {step} of 3</p>
        </div>

        <div className={`spa-card spa-card--padded${step === 3 ? ' checkout-card--payment' : ''}`}>
          {mixedEvents && (
            <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
              <strong>Checkout is one event at a time.</strong> Your cart has tickets for{' '}
              {groups.length} events ({groups.map((g) => g.title).join(', ')}).{' '}
              <Link to="/cart">Return to your cart</Link> and remove tickets for all but
              one event, then check out again for the rest.
            </div>
          )}
          {sessionExpired && (
            <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
              Your session expired. Your cart is saved.{' '}
              <Link to="/login" state={{ from: { pathname: '/checkout' } }}>Sign in to continue checkout</Link>
            </div>
          )}
          {fraudBlocked && (
            <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
              <strong>We&apos;re unable to process your payment at this time due to security concerns.</strong>{' '}
              Please <Link to="/contact">contact support</Link> for help completing your order.
            </div>
          )}
          {verificationNotice && (
            <div className="spa-alert spa-alert--warning" role="status" style={{ marginBottom: 16 }}>
              Your transaction requires additional verification. Your order is under
              review and your tickets will be held until it is approved — we&apos;ll
              email you when the review is complete.
            </div>
          )}
          {verifyError && step !== 3 && (
            <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
              {verifyError}{' '}
              {invalidItems.length > 0 && <><Link to="/cart">Review Cart</Link>{' '}</>}
              <button type="button" onClick={() => void runVerify()} className="spa-btn spa-btn--secondary">
                Retry verification
              </button>
            </div>
          )}

          {step === 1 && (
            <>
              <h2 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>Cart Summary</h2>
              {renderSummary()}
              {priceChangeNotice}
              <div className="checkout-actions">
              <button onClick={() => setStep(2)} disabled={mixedEvents} className="spa-btn spa-btn--gradient">
                Continue
              </button>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <h2 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>Your Details</h2>
              {renderSummary(true)}
              <p style={{ fontSize: 14, color: '#475569', marginBottom: 16 }}>
                Tickets and your receipt go to your account email. To use a
                different name or email, update them in{' '}
                <Link to="/settings/account">Account settings</Link> before paying.
              </p>
              <div className="spa-field">
                <label htmlFor="checkout-full-name">Full Name</label>
                <input id="checkout-full-name" name="fullName" type="text"
                  value={billingDetails.fullName} readOnly
                  className="spa-input" placeholder="Full name" autoComplete="name" />
              </div>
              <div className="spa-field">
                <label htmlFor="checkout-email">Email</label>
                <input id="checkout-email" name="email" type="email"
                  value={billingDetails.email} readOnly
                  className="spa-input" placeholder="name@example.com" autoComplete="email" inputMode="email" />
              </div>
              <div className="checkout-actions">
                <button type="button" onClick={() => setStep(1)} className="spa-btn spa-btn--secondary">
                  ← Back to summary
                </button>
                <button type="button" onClick={() => setStep(3)}
                  disabled={mixedEvents}
                  className="spa-btn spa-btn--gradient">
                  Continue to Payment
                </button>
              </div>
            </>
          )}

          {step === 3 && pendingCharge && (
            <>
              <h2 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>Payment pending</h2>
              {renderSummary(true)}
              <p style={{ fontSize: 14, color: '#475569', marginBottom: 16 }}>
                {pendingCharge.message || 'Your bank needs one more step to authorize this payment.'}
              </p>
              <p style={{ fontSize: 14, color: '#475569' }} role="status">
                {pollTimedOut
                  ? 'Automatic checking timed out. Your payment may still complete — check the status manually below. Do not pay again.'
                  : 'Checking your order status automatically… Do not pay again while this is pending.'}
              </p>

              {actionType === 'open_url' && pendingCharge.action?.url && (
                isSafeHttpsUrl(pendingCharge.action.url) ? (
                  <p style={{ fontSize: 14, marginBottom: 16 }}>
                    <a href={pendingCharge.action.url} target="_blank" rel="noreferrer">
                      Complete authorization with your bank
                    </a>
                    , then check your order status here — confirmation arrives automatically.
                  </p>
                ) : (
                  <p style={{ fontSize: 14, marginBottom: 16 }} role="alert">
                    The bank authorization link could not be verified, so it was not shown. Check your order status here — do not pay again.
                  </p>
                )
              )}

              {actionCopy && (
                <div className="spa-field">
                  <label htmlFor="charge-action-value">{actionCopy.label}</label>
                  <input id="charge-action-value"
                    type={actionCopy.type ?? 'text'}
                    inputMode={actionCopy.inputMode}
                    autoComplete={actionCopy.autoComplete}
                    value={actionValue}
                    onChange={(e) => setActionValue(e.target.value)}
                    className="spa-input" />
                  <p style={{ fontSize: 12, color: '#475569', marginTop: 4 }}>{actionCopy.hint}</p>
                </div>
              )}

              {actionError && <div className="spa-alert spa-alert--error" role="alert">{actionError}</div>}
              {error && <div className="spa-alert spa-alert--error" role="alert">{error}</div>}

              <div className="checkout-actions">
                {actionCopy ? (
                  <button type="button" onClick={handleActionSubmit}
                    disabled={actionSubmitting || !actionValue.trim()}
                    className="spa-btn spa-btn--gradient">
                    {actionSubmitting ? 'Confirming…' : 'Confirm payment'}
                  </button>
                ) : (
                  <button type="button" onClick={handleActionSubmit} disabled={actionSubmitting}
                    className="spa-btn spa-btn--gradient">
                    {actionSubmitting ? 'Checking…' : 'Check status now'}
                  </button>
                )}
                {pendingCharge.orderId && (
                  <Link to={`/order/${encodeURIComponent(pendingCharge.orderId)}/confirmation`} className="spa-btn spa-btn--secondary">
                    View order status
                  </Link>
                )}
              </div>
            </>
          )}

          {step === 3 && !pendingCharge && (
            <>
              <h2 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>Payment</h2>
              {renderSummary(true)}
              {priceChangeNotice}
              {verifyError && (
                <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 12 }}>
                  {verifyError}{' '}
                  {invalidItems.length > 0 && <><Link to="/cart">Review Cart</Link>{' '}</>}
                  <button type="button" onClick={() => void runVerify()} className="spa-btn spa-btn--secondary">
                    Retry verification
                  </button>
                </div>
              )}
              {error && <div className="spa-alert spa-alert--error" role="alert">{error}</div>}

              {unknownOutcome && (
                <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
                  <strong>Payment outcome unknown.</strong> Paying again could double-charge you,
                  so the pay button is disabled. Use the safe check — it reuses the same
                  payment reference.
                  <div style={{ marginTop: 8 }}>
                    <button type="button" onClick={() => void handleManualCheck()} disabled={loading}
                      className="spa-btn spa-btn--gradient">
                      {loading ? 'Checking…' : 'Check safely (same reference)'}
                    </button>
                  </div>
                </div>
              )}

              {methodsLoading ? (
                <p style={{ fontSize: 14, color: '#475569' }} role="status">Loading saved payment methods…</p>
              ) : (
                <>
                  {methodsError && (
                    <div className="spa-alert spa-alert--warning" role="alert">
                      {methodsError} You can still pay with a new card below.
                    </div>
                  )}
                  {methods.length > 0 && (
                    <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
                      {methods.map((method) => (
                        <SavedPaymentMethodCard
                          key={method.id}
                          method={method}
                          selected={selection === method.id}
                          onSelect={(m) => setSelection(m.id)}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}

              {methods.length > 0 && (
                <label style={{
                  display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12, marginBottom: 16,
                  border: `1px solid ${selection === 'new' ? '#4f46e5' : '#e2e8f0'}`, borderRadius: 10, cursor: 'pointer',
                }}>
                  <input type="radio" name="saved-payment-method" checked={selection === 'new'}
                    onChange={() => setSelection('new')} style={{ marginTop: 3 }}
                    aria-label="Pay with a new payment method" />
                  <span style={{ fontSize: 14, fontWeight: 600 }}>Pay with a new card / method</span>
                </label>
              )}

              {selection === 'new' && (
                <div style={{ marginBottom: 16 }}>
                  <PaymentForm
                    amount={displayTotal}
                    currency={displayCurrency || 'NGN'}
                    email={billingDetails.email}
                    gateway={gateway}
                    isLoading={loading}
                    disabled={payDisabled}
                    submitLabel={`Pay ${formatMoney(displayTotal, displayCurrency)} and Complete Order`}
                    beforeSubmit={(
                  <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14 }}>
                    <input type="checkbox" checked={saveConsent}
                      onChange={(e) => setSaveConsent(e.target.checked)} style={{ marginTop: 3 }} />
                    <span>
                      Save this method for next time. Your card number is never stored.
                    </span>
                  </label>
                    )}
                    onSuccess={() => {}}
                    onError={(message) => setError(message)}
                    onGatewayChange={setGateway}
                    onSubmit={({ gateway: chosen }) => {
                      setGateway(chosen);
                      void handleSubmit(chosen);
                    }}
                  />
                </div>
              )}

              <div className="checkout-actions checkout-actions--payment">
                <button type="button" onClick={() => setStep(2)} disabled={loading} className="spa-btn spa-btn--secondary">
                  ← Back to details
                </button>
                {selection !== 'new' && (
                  <button type="button" onClick={() => void handleSubmit()} disabled={payDisabled} className="spa-btn spa-btn--gradient">
                    {loading ? 'Processing payment...' : `Pay ${formatMoney(displayTotal, displayCurrency)} and Complete Order`}
                  </button>
                )}
              </div>
              {!priceChangeConfirmed && (
                <p style={{ fontSize: 13, color: '#475569', marginTop: 8 }}>
                  Confirm the new price above to enable payment.
                </p>
              )}
              {invalidItems.length > 0 && (
                <div className="spa-alert spa-alert--error" role="alert" style={{ marginTop: 8 }}>
                  Remove unavailable items in your cart to continue.
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default CheckoutPage;
