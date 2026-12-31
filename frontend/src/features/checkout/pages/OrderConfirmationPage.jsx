import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useCartContext } from '../context/CartContext';
import { checkoutService } from '../services/checkoutService';
import { normalizeOrder, claimCartClearForOrder } from '../utils/checkoutFlow';
import { OrderConfirmationSkeleton } from '../components/Skeletons';
import OrderConfirmation from '../components/OrderConfirmation';
import {
  showPaymentMethodAddedToast, claimPaymentMethodToast,
} from '../../payment/paymentMethodToast';

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 120000;

const OrderConfirmationPage = () => {
  const { orderId } = useParams();
  const navigate = useNavigate();
  const { cart, loading: cartLoading, clearCart } = useCartContext();
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const pollStartedRef = useRef(null);
  const clearedForRef = useRef(null);

  const retryTimerRef = useRef(null);
  const fetchOrder = useCallback(async (attempt = 0) => {
    if (!orderId) {
      setError('Order ID not specified');
      setLoading(false);
      return null;
    }
    try {
      const body = await checkoutService.getOrder(orderId);
      const normalized = normalizeOrder(body);
      if (!normalized) {
        // An empty/fake order body must never render as a success.
        setError('Order not found');
        return null;
      }
      setOrder(normalized);
      setError(null);
      // PRD 270: payment-method-added toast on real capture signal.
      if (normalized.normalizedStatus === 'success' && normalized.paymentMethodSaved
        && claimPaymentMethodToast(normalized.id, normalized.savedPaymentMethodId)) {
        showPaymentMethodAddedToast(navigate, normalized.savedPaymentMethodId);
      }
      return normalized;
    } catch (err) {
      const status = err?.response?.status;
      if (status === 401) {
        navigate('/login', { state: { from: { pathname: `/order/${encodeURIComponent(orderId)}/confirmation` } } });
        return null;
      }
      // PRD 312: a network failure auto-retries once after a delay.
      if (!err?.response && attempt === 0) {
        retryTimerRef.current = setTimeout(() => { void fetchOrder(1); }, 2000);
        return null;
      }
      setError(
        status === 404
          ? 'Order not found'
          : status === 403
            ? 'You do not have permission to view this order'
            : 'Something went wrong loading your order. Please try again.',
      );
      return null;
    } finally {
      // Keep the skeleton up while the one auto-retry is pending.
      setLoading((prev) => (retryTimerRef.current && attempt === 0 ? prev : false));
      if (attempt > 0) retryTimerRef.current = null;
    }
  }, [orderId, navigate]);

  useEffect(() => {
    pollStartedRef.current = Date.now();
    void fetchOrder();
  }, [fetchOrder]);

  // Finding #84: clear the cart only when this successful order is the
  // in-progress checkout attempt recorded for the current cart — never
  // merely because a success link was opened.
  useEffect(() => {
    if (order?.normalizedStatus !== 'success' || cartLoading) return;
    if (clearedForRef.current === order.id) return;
    clearedForRef.current = order.id;
    if (claimCartClearForOrder(order.id, cart)) {
      void clearCart();
    }
  }, [order, cart, cartLoading, clearCart]);

  useEffect(() => () => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
  }, []);

  // Poll while pending until a terminal status or the timeout, after
  // which a manual "Check payment status" remains available.
  useEffect(() => {
    if (!order || order.normalizedStatus !== 'pending' || pollTimedOut) return undefined;
    if (!pollStartedRef.current) pollStartedRef.current = Date.now();
    const interval = window.setInterval(() => {
      if (Date.now() - pollStartedRef.current > POLL_TIMEOUT_MS) {
        setPollTimedOut(true);
        window.clearInterval(interval);
        return;
      }
      void fetchOrder();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [order, pollTimedOut, fetchOrder]);

  const handleCheckStatus = useCallback(async () => {
    setChecking(true);
    setPollTimedOut(false);
    pollStartedRef.current = Date.now();
    try {
      await fetchOrder();
    } finally {
      setChecking(false);
    }
  }, [fetchOrder]);

  const handleContinueShopping = useCallback(() => navigate('/events'), [navigate]);
  const handleViewTickets = useCallback(() => navigate('/my-tickets'), [navigate]);

  if (loading) {
    return <OrderConfirmationSkeleton />;
  }

  if (error || !order) {
    return (
      <div className="p-4 sm:p-6 md:p-10">
        <div className="mx-auto max-w-2xl bg-white rounded-xl border border-slate-200 p-5 shadow-sm sm:p-6">
          <h1 className="text-xl font-bold text-slate-900 mb-2">Unable to Load Order</h1>
          <p className="text-slate-500 mb-4">{error || 'We could not find this order.'}</p>
          <div className="flex flex-wrap gap-3">
            <button
              onClick={() => void handleCheckStatus()}
              disabled={checking}
              className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium shadow-sm hover:bg-indigo-700 transition-colors disabled:opacity-60"
            >
              {checking ? 'Checking…' : 'Check again'}
            </button>
            <Link
              to="/dashboard"
              className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Back to dashboard
            </Link>
            <Link
              to="/my-tickets"
              className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              View my tickets
            </Link>
            <Link
              to="/help"
              className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Contact support
            </Link>
            <button
              onClick={() => navigate('/events')}
              className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              ← Back to Events
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-2xl">
        <OrderConfirmation
          orderId={String(order.id)}
          total={order.total ?? 0}
          currency={order.currency}
          eventTitle={order.eventTitle || order.tickets?.[0]?.eventTitle}
          eventDate={order.eventDate || order.tickets?.[0]?.eventStart}
          eventTimezone={order.eventTimezone || order.tickets?.[0]?.eventTimezone}
          priceBreakdown={order.priceBreakdown}
          eventVenue={order.eventVenue || order.tickets?.[0]?.eventVenue}
          createdAt={order.createdAt}
          onTryAgain={() => navigate('/cart')}
          status={order.normalizedStatus}
          items={order.items}
          tickets={order.tickets}
          ticketCount={order.ticketCount}
          paymentMethod={order.paymentGateway}
          onContinueShopping={handleContinueShopping}
          onViewTickets={handleViewTickets}
          onCheckStatus={handleCheckStatus}
          checkingStatus={checking}
          pollTimedOut={pollTimedOut}
          requiresAdditionalVerification={order.requiresAdditionalVerification}
        />
      </div>
    </div>
  );
};

export default OrderConfirmationPage;
