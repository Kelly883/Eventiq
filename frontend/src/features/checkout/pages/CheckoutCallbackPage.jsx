import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useCartContext } from '../context/CartContext';
import { checkoutService } from '../services/checkoutService';
import { normalizeOrder, claimCartClearForOrder } from '../utils/checkoutFlow';
import {
  showPaymentMethodAddedToast, claimPaymentMethodToast,
} from '../../payment/paymentMethodToast';

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 120000;

const CheckoutCallbackPage = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { cart, loading: cartLoading, clearCart } = useCartContext();
  const orderId = searchParams.get('orderId');
  const [order, setOrder] = useState(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [errorStatus, setErrorStatus] = useState(null);
  const pollStartedRef = useRef(Date.now());

  const fetchOrderStatus = useCallback(async () => {
    if (!orderId) {
      setErrorStatus(null);
      setError('We could not identify the order that was paid for.');
      return;
    }
    try {
      const body = await checkoutService.getOrder(orderId);
      const normalized = normalizeOrder(body);
      if (!normalized) {
        setError('This order was not found or is not available to your account.');
        return;
      }
      setOrder(normalized);
      setError('');
      setErrorStatus(null);
    } catch (requestError) {
      const status = requestError.response?.status;
      setErrorStatus(status ?? null);
      setError(
        status === 404
          ? 'This order was not found or is not available to your account.'
          : status === 401
            ? 'Your session expired. Sign in to check this payment — do not pay again.'
            : 'We could not check this payment yet.',
      );
    }
  }, [orderId]);

  useEffect(() => {
    pollStartedRef.current = Date.now();
    void fetchOrderStatus();
  }, [fetchOrderStatus]);

  useEffect(() => {
    if (!order || order.normalizedStatus !== 'pending' || pollTimedOut) return undefined;
    const interval = window.setInterval(() => {
      if (Date.now() - pollStartedRef.current > POLL_TIMEOUT_MS) {
        setPollTimedOut(true);
        window.clearInterval(interval);
        return;
      }
      void fetchOrderStatus();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [fetchOrderStatus, order, pollTimedOut]);

  useEffect(() => {
    if (order?.normalizedStatus !== 'success' || cartLoading) return;
    // PRD 270: capture succeeded server-side -> added toast with
    // View Payment Methods action (once per order).
    if (order.paymentMethodSaved && claimPaymentMethodToast(order.id, order.savedPaymentMethodId)) {
      showPaymentMethodAddedToast(navigate, order.savedPaymentMethodId);
    }
    // Finding #84: only clear when this success belongs to the
    // in-progress checkout attempt recorded for this cart.
    if (claimCartClearForOrder(order.id, cart)) {
      void clearCart();
    }
    navigate(`/order/${encodeURIComponent(order.id)}/confirmation`, { replace: true });
  }, [cart, cartLoading, clearCart, navigate, order]);

  const handleManualCheck = async () => {
    setChecking(true);
    setPollTimedOut(false);
    pollStartedRef.current = Date.now();
    try {
      await fetchOrderStatus();
    } finally {
      setChecking(false);
    }
  };

  if (error) {
    return (
      <div className="p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-2xl bg-white rounded-xl border border-slate-200 p-5 shadow-sm sm:p-6">
          <h1 className="text-2xl font-bold text-slate-900 mb-2">Unable to Confirm Payment</h1>
          <p className="text-slate-500 mb-4">{error} Please do not pay again until this order's status is known.</p>
          <div className="flex flex-wrap gap-3">
            {orderId && (
              <button
                type="button"
                onClick={() => void handleManualCheck()}
                disabled={checking}
                className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium disabled:opacity-60"
              >
                {checking ? 'Checking…' : 'Check payment status'}
              </button>
            )}
            {errorStatus === 401 && (
              <Link to="/login" state={{ from: { pathname: '/checkout/callback', search: orderId ? `?orderId=${encodeURIComponent(orderId)}` : '' } }} className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium">
                Sign in to check this payment
              </Link>
            )}
            <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700">
              View my tickets
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!order || order.normalizedStatus === 'pending') {
    return (
      <div className="p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-2xl bg-white rounded-xl border border-slate-200 p-5 shadow-sm sm:p-6">
          <h1 className="text-2xl font-bold text-slate-900 mb-2">Confirming Your Payment</h1>
          <p className="text-slate-500 mb-4" role="status">
            {pollTimedOut
              ? 'Automatic checking timed out, but your payment may still complete. Check manually below — do not pay again.'
              : 'We are verifying the payment with the provider. This page will update automatically when confirmation arrives. Do not pay again while it is pending.'}
          </p>
          {pollTimedOut && (
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => void handleManualCheck()}
                disabled={checking}
                className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium disabled:opacity-60"
              >
                {checking ? 'Checking…' : 'Check payment status'}
              </button>
              {orderId && (
                <Link
                  to={`/order/${encodeURIComponent(orderId)}/confirmation`}
                  className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700"
                >
                  View order status
                </Link>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-2xl bg-white rounded-xl border border-slate-200 p-5 shadow-sm sm:p-6">
        <h1 className="text-2xl font-bold text-slate-900 mb-2">Payment Was Not Completed</h1>
        <p className="text-slate-500 mb-4">
          The payment provider reported that this payment did not complete. Your cart has been kept so you can try again.
        </p>
        <Link to="/cart" className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium">
          Return to Cart
        </Link>
      </div>
    </div>
  );
};

export default CheckoutCallbackPage;
