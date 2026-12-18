import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../../lib/api';
import { useAuthContext } from '../../../features/auth/context/AuthContext';
import { useCartContext } from '../context/CartContext';
import { CheckoutSkeleton } from '../components/Skeletons';
import { checkoutService } from '../services/checkoutService';
import SavedPaymentMethodCard from '../../payment/components/SavedPaymentMethodCard';
import {
  chargeResponseFromError,
  isChargeableMethod,
  listPaymentMethods,
  paymentApiError,
  submitChargeAction,
} from '../../payment/services/savedMethodCharge';
import '../../../styles/shared-pages.css';

const ACTION_COPY = {
  send_otp: { label: 'One-time code (OTP)', hint: 'Enter the code your bank sent you.', inputMode: 'numeric', autoComplete: 'one-time-code' },
  send_pin: { label: 'Card PIN', hint: 'Enter your card PIN to authorize this charge.', inputMode: 'numeric', autoComplete: 'off', type: 'password' },
  send_phone: { label: 'Phone number', hint: 'Enter the phone number linked to this card.', inputMode: 'tel', autoComplete: 'tel' },
  send_birthday: { label: 'Date of birth', hint: 'Enter your date of birth (YYYY-MM-DD).', type: 'date' },
};

const newIdempotencyKey = () =>
  (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `checkout-${Date.now()}-${Math.random()}`);

const CheckoutPage = () => {
  const navigate = useNavigate();
  const { user } = useAuthContext();
  const { cart } = useCartContext();
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState(null);
  const [billingDetails, setBillingDetails] = useState({
    fullName: user?.name || '',
    email: user?.email || '',
  });

  // Saved-method state. selection: 'new' or a payment-method id.
  const [methods, setMethods] = useState([]);
  const [methodsLoading, setMethodsLoading] = useState(true);
  const [methodsError, setMethodsError] = useState(null);
  const [selection, setSelection] = useState('new');
  const [gateway, setGateway] = useState('paystack');
  const [saveConsent, setSaveConsent] = useState(false);

  // Requires-action state for a paused saved-method charge.
  const [pendingCharge, setPendingCharge] = useState(null); // {paymentId, orderId, action, message}
  const [actionValue, setActionValue] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);
  const [actionError, setActionError] = useState(null);

  useEffect(() => {
    if (cart.length === 0) {
      setError('Your cart is empty');
      const redirectTimer = setTimeout(() => navigate('/cart', { replace: true }), 1500);
      return () => clearTimeout(redirectTimer);
    }
    setError(null);
    setInitialLoading(false);
    return undefined;
  }, [cart.length, navigate]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await listPaymentMethods();
        if (cancelled) return;
        setMethods(list);
        // Preselect the default chargeable method, if any.
        const preferred = list.find((m) => m.isDefault && isChargeableMethod(m))
          ?? list.find(isChargeableMethod);
        if (preferred) setSelection(preferred.id);
      } catch (err) {
        // Non-blocking: the buyer can still pay with a new card.
        if (!cancelled) setMethodsError(paymentApiError(err, 'Could not load saved payment methods.'));
      } finally {
        if (!cancelled) setMethodsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const handleChargeResult = (result) => {
    if (!result) return false;
    if (result.charge_status === 'success') {
      navigate(`/order/${result.order_id}/confirmation`);
      return true;
    }
    if (result.requires_action || result.charge_status === 'pending' || result.charge_status === 'requires_action') {
      setPendingCharge({
        paymentId: result.payment_id,
        orderId: result.order_id,
        action: result.action ?? { type: 'pending' },
        message: result.message,
      });
      setActionValue('');
      setActionError(null);
      return true;
    }
    if (result.charge_status === 'failed') {
      setPendingCharge(null);
      setError(result.message || 'Your saved payment method was declined. Try another method.');
      return true;
    }
    return false;
  };

  const handleSubmit = async () => {
    setLoading(true);
    setError(null);
    try {
      if (cart.length === 0) {
        setError('Your cart is empty');
        return;
      }
      await api.post('/cart/verify', { items: cart });
      const paymentMethod = selection === 'new'
        ? null
        : methods.find((m) => m.id === selection && isChargeableMethod(m)) ?? null;
      if (selection !== 'new' && !paymentMethod) {
        setError('That saved payment method can no longer be charged. Choose another way to pay.');
        return;
      }
      const data = await checkoutService.createPaymentIntent({
        eventId: cart[0]?.event_id,
        items: cart,
        gateway,
        paymentMethod,
        savePaymentMethod: saveConsent,
        idempotencyKey: newIdempotencyKey(),
      });

      if (paymentMethod) {
        if (!handleChargeResult(data)) {
          setError(data?.message || 'Payment is being confirmed. Check your orders shortly — do not pay again yet.');
        }
        return;
      }

      const orderId = data?.order_id;
      if (!orderId) throw new Error('Checkout did not return an order ID');
      const gatewayUrl = data?.gateway_data?.authorization_url || data?.gateway_data?.link;
      if (!gatewayUrl) throw new Error('Payment gateway did not return a checkout URL');
      window.location.assign(gatewayUrl);
    } catch (err) {
      // A declined saved-method charge is HTTP 402 with a charge body.
      const charge = chargeResponseFromError(err);
      if (charge && handleChargeResult(charge)) return;
      setError(paymentApiError(err, 'Failed to process checkout. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const handleActionSubmit = async () => {
    if (!pendingCharge) return;
    const type = pendingCharge.action?.type ?? 'pending';
    setActionSubmitting(true);
    setActionError(null);
    try {
      const result = await submitChargeAction(pendingCharge.paymentId, {
        action_type: type,
        ...(type === 'pending' || type === 'open_url' ? {} : { value: actionValue.trim() }),
      });
      handleChargeResult(result);
    } catch (err) {
      const charge = chargeResponseFromError(err);
      if (charge && handleChargeResult(charge)) return;
      setActionError(paymentApiError(err, 'Could not complete that step. Please try again.'));
    } finally {
      setActionSubmitting(false);
    }
  };

  if (initialLoading) return <CheckoutSkeleton />;

  if (error && cart.length === 0) {
    return (
      <div className="spa-page">
        <div className="spa-container" style={{ maxWidth: 600 }}>
          <div className="spa-card spa-card--padded spa-empty">
            <h2 className="spa-empty__title">Cart Empty</h2>
            <p className="spa-empty__text">{error}</p>
            <button onClick={() => navigate('/cart', { replace: true })} className="spa-btn spa-btn--primary">
              ← Return to Cart
            </button>
          </div>
        </div>
      </div>
    );
  }

  const actionType = pendingCharge?.action?.type;
  const actionCopy = ACTION_COPY[actionType];

  return (
    <div className="spa-page">
      <div className="spa-container" style={{ maxWidth: 640 }}>
        <div className="spa-page__header">
          <h1 className="spa-page__title">Checkout</h1>
          <p className="spa-page__subtitle">Step {step} of 3</p>
        </div>

        <div className="spa-card spa-card--padded">
          {step === 1 && (
            <>
              <h3 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>Cart Summary</h3>
              <p style={{ fontSize: 14, color: '#666', marginBottom: 20 }}>
                Your cart contains {cart.length} item(s)
              </p>
              <button onClick={() => setStep(2)} className="spa-btn spa-btn--primary">
                Proceed to Checkout
              </button>
            </>
          )}

          {step === 2 && (
            <>
              <h3 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>Billing Information</h3>
              <p style={{ fontSize: 14, color: '#666', marginBottom: 20 }}>
                Please fill in your billing information to complete the purchase.
              </p>
              <div className="spa-field">
                <label htmlFor="checkout-full-name">Full Name</label>
                <input id="checkout-full-name" name="fullName" type="text"
                  value={billingDetails.fullName}
                  onChange={(e) => setBillingDetails((d) => ({ ...d, fullName: e.target.value }))}
                  className="spa-input" placeholder="Full name" required />
              </div>
              <div className="spa-field">
                <label htmlFor="checkout-email">Email</label>
                <input id="checkout-email" name="email" type="email"
                  value={billingDetails.email}
                  onChange={(e) => setBillingDetails((d) => ({ ...d, email: e.target.value }))}
                  className="spa-input" placeholder="name@example.com" required />
              </div>
              <div style={{ display: 'flex', gap: 12, marginTop: 8 }}>
                <button type="button" onClick={() => setStep(1)} className="spa-btn spa-btn--secondary">
                  ← Back to Cart
                </button>
                <button type="button" onClick={() => setStep(3)}
                  disabled={!billingDetails.fullName.trim() || !billingDetails.email.trim()}
                  className="spa-btn spa-btn--primary">
                  Continue to Payment
                </button>
              </div>
            </>
          )}

          {step === 3 && pendingCharge && (
            <>
              <h3 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>One more step</h3>
              <p style={{ fontSize: 14, color: '#666', marginBottom: 16 }}>
                {pendingCharge.message || 'Your bank needs one more step to authorize this payment.'}
              </p>

              {actionType === 'open_url' && pendingCharge.action?.url && (
                <p style={{ fontSize: 14, marginBottom: 16 }}>
                  <a href={pendingCharge.action.url} target="_blank" rel="noreferrer">
                    Complete authorization with your bank
                  </a>
                  , then check your order status — confirmation arrives automatically.
                </p>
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
                  <p style={{ fontSize: 12, color: '#666', marginTop: 4 }}>{actionCopy.hint}</p>
                </div>
              )}

              {actionType === 'pending' && (
                <p style={{ fontSize: 14, color: '#666' }}>
                  Your payment is being confirmed by the gateway. Do not pay again — check again in a moment.
                </p>
              )}

              {actionError && <p role="alert" style={{ color: '#b91c1c', fontSize: 14 }}>{actionError}</p>}

              <div style={{ display: 'flex', gap: 12, marginTop: 16 }}>
                <button type="button" disabled={actionSubmitting}
                  onClick={() => { setPendingCharge(null); setActionValue(''); }}
                  className="spa-btn spa-btn--secondary">
                  Use a different method
                </button>
                {actionType !== 'open_url' && (
                  <button type="button" onClick={handleActionSubmit}
                    disabled={actionSubmitting || (Boolean(actionCopy) && !actionValue.trim())}
                    className="spa-btn spa-btn--primary">
                    {actionSubmitting ? 'Confirming…' : actionType === 'pending' ? 'Check status' : 'Confirm payment'}
                  </button>
                )}
              </div>
            </>
          )}

          {step === 3 && !pendingCharge && (
            <>
              <h3 style={{ margin: '0 0 8px', fontSize: '1.125rem', fontWeight: 700 }}>Payment Information</h3>
              <p style={{ fontSize: 14, color: '#666', marginBottom: 16 }}>
                Pay with a saved method, or securely through Paystack or Flutterwave. No card details are stored on our servers.
              </p>

              {error && <p role="alert" style={{ color: '#b91c1c', fontSize: 14, marginBottom: 12 }}>{error}</p>}

              {methodsLoading ? (
                <p style={{ fontSize: 14, color: '#666' }} role="status">Loading saved payment methods…</p>
              ) : (
                <>
                  {methodsError && (
                    <p style={{ fontSize: 13, color: '#b45309', marginBottom: 12 }}>
                      {methodsError} You can still pay with a new card below.
                    </p>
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

              <label style={{
                display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12, marginBottom: 16,
                border: `1px solid ${selection === 'new' ? '#4f46e5' : '#e2e8f0'}`, borderRadius: 10, cursor: 'pointer',
              }}>
                <input type="radio" name="saved-payment-method" checked={selection === 'new'}
                  onChange={() => setSelection('new')} style={{ marginTop: 3 }}
                  aria-label="Pay with a new payment method" />
                <span style={{ fontSize: 14, fontWeight: 600 }}>Pay with a new card / method</span>
              </label>

              {selection === 'new' && (
                <div style={{ marginBottom: 16 }}>
                  <fieldset style={{ border: 'none', padding: 0, margin: '0 0 12px' }}>
                    <legend style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>Payment gateway</legend>
                    <div style={{ display: 'flex', gap: 16 }}>
                      {[{ value: 'paystack', label: 'Paystack' }, { value: 'flutterwave', label: 'Flutterwave' }].map((g) => (
                        <label key={g.value} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
                          <input type="radio" name="gateway" value={g.value}
                            checked={gateway === g.value} onChange={() => setGateway(g.value)} />
                          {g.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14 }}>
                    <input type="checkbox" checked={saveConsent}
                      onChange={(e) => setSaveConsent(e.target.checked)} style={{ marginTop: 3 }} />
                    <span>
                      Save this payment method for faster checkout next time.
                      Only a gateway token is stored — never your card number.
                    </span>
                  </label>
                </div>
              )}

              <div style={{ display: 'flex', gap: 12 }}>
                <button type="button" onClick={() => setStep(2)} disabled={loading} className="spa-btn spa-btn--secondary">
                  ← Back
                </button>
                <button type="button" onClick={handleSubmit} disabled={loading || methodsLoading} className="spa-btn spa-btn--primary">
                  {loading ? 'Processing payment...' : 'Pay and Complete Order'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default CheckoutPage;
