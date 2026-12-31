import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCartContext } from '../context/CartContext';
import { checkoutService } from '../services/checkoutService';
import { CartSkeleton } from '../components/Skeletons';
import CartItemRow from '../components/CartItemRow';
import {
  groupCartByEvent,
  detectPriceChanges,
  formatMoney,
  cartItemQuantity,
  cartItemTierId,
  cartItemTierName,
  cartItemTitle,
  cartItemUnitPrice,
  formatEventDate,
} from '../utils/checkoutFlow';
import '../../../styles/shared-pages.css';

const CartPage = () => {
  const navigate = useNavigate();
  const { cart, removeFromCart, updateQuantity, clearCart, cartCorrupted, cartSyncError, retryCartSync } = useCartContext();
  const [updateError, setUpdateError] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState(null);
  const [verify, setVerify] = useState(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [updatingTierId, setUpdatingTierId] = useState(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const verifySeqRef = useRef(0);

  const groups = groupCartByEvent(cart);
  const mixedEvents = groups.length > 1;
  const itemCount = cart.reduce((sum, item) => sum + cartItemQuantity(item), 0);
  const localTotal = cart.reduce(
    (sum, item) => sum + (cartItemUnitPrice(item) || 0) * cartItemQuantity(item),
    0,
  );
  // Display currency/total come from the server verify response when we
  // have it — that is what checkout will charge. Local cart values are
  // only a pre-verify estimate, labelled as such.
  const displayCurrency = verify?.currency || cart.find((item) => item.currency)?.currency || null;
  const displayTotal = verify ? verify.total : localTotal;
  // Pre-verify estimate must never sum across currencies: a mixed-
  // currency cart shows each currency's estimate separately.
  const localTotalsByCurrency = cart.reduce((acc, item) => {
    const code = String(item.currency || displayCurrency || 'NGN').toUpperCase();
    acc[code] = (acc[code] || 0) + (cartItemUnitPrice(item) || 0) * cartItemQuantity(item);
    return acc;
  }, {});
  const mixedCurrencies = !verify && Object.keys(localTotalsByCurrency).length > 1;
  const displayTotalLabel = mixedCurrencies
    ? Object.entries(localTotalsByCurrency).map(([code, amt]) => formatMoney(amt, code)).join(' · ')
    : formatMoney(displayTotal, displayCurrency);
  const priceChanges = detectPriceChanges(cart, verify);
  const invalidItems = verify?.items.filter((i) => !i.valid) || [];

  const runVerify = useCallback(async () => {
    const seq = ++verifySeqRef.current;
    if (cart.length === 0) {
      setVerify(null);
      setVerifyError(null);
      setVerifying(false);
      setInitialLoading(false);
      return;
    }
    setVerifying(true);
    try {
      // Guest-safe: verifying a guest cart never triggers session-expired.
      const result = await checkoutService.verifyCart(cart);
      if (seq !== verifySeqRef.current) return; // stale cart verify
      setVerify(result);
      setVerifyError(
        result && !result.valid
          ? 'Some cart items are unavailable. Please review the items below before checkout.'
          : null,
      );
    } catch {
      if (seq !== verifySeqRef.current) return;
      setVerify(null);
      setVerifyError('We could not verify prices and availability just now. You can retry, or continue — prices are re-checked at checkout.');
    } finally {
      if (seq === verifySeqRef.current) {
        setVerifying(false);
        setInitialLoading(false);
      }
    }
  }, [cart]);

  useEffect(() => {
    void runVerify();
  }, [runVerify]);

  if (initialLoading) {
    return <CartSkeleton />;
  }

  const serverLine = (item) =>
    verify?.items.find((i) => String(i.ticketTierId) === String(cartItemTierId(item)));

  const stats = [
    { label: 'Tickets', value: itemCount },
    { label: 'Events', value: groups.length },
    {
      label: verify ? 'Total' : 'Estimated total',
      value: cart.length === 0 ? '—' : displayTotalLabel,
    },
  ];

  const removeAllForGroup = async (group) => {
    const results = await Promise.allSettled(group.items.map((item) => removeFromCart(item)));
    if (results.some((r) => r.status === 'rejected')) setUpdateError(true);
  };

  return (
    <div className="spa-page cart-page">
      <div className="mx-auto w-full max-w-4xl">
        {/* Gradient hero, matching NotificationsInboxPage. Stats are
            real cart counts; the total is labelled estimated until
            the server verify response lands. */}
        <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-indigo-700 via-violet-600 to-rose-500 p-5 text-white shadow-lg shadow-indigo-200 sm:p-6">
          <h1 className="text-2xl font-extrabold tracking-tight sm:text-3xl">Your Cart</h1>
          <p className="mt-1 text-sm text-white/85" role={verifying ? 'status' : undefined}>
            {cart.length === 0
              ? 'No tickets yet.'
              : verifying
                ? 'Verifying prices…'
                : verify
                  ? 'Prices verified — ready when you are.'
                  : 'Prices are re-checked at checkout.'}
          </p>
          <dl className="mt-5 grid grid-cols-3 gap-2 sm:gap-3" aria-label="Cart counts">
            {stats.map((stat) => (
              <div key={stat.label} className="min-w-0 rounded-2xl bg-white/15 px-3 py-2.5 backdrop-blur-sm">
                <dd className="break-words text-base font-extrabold leading-tight [overflow-wrap:anywhere] sm:text-2xl">{stat.value}</dd>
                <dt className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-white/80">{stat.label}</dt>
              </div>
            ))}
          </dl>
        </section>

        {cartCorrupted && (
          <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
            We had trouble loading your cart. Your saved cart could not be read — clear it to start again.
            <button type="button" onClick={() => void clearCart?.()} className="spa-btn spa-btn--secondary" style={{ marginLeft: 12 }}>
              Clear Cart
            </button>
          </div>
        )}
        {(cartSyncError || updateError) && (
          <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
            We could not update your cart. Your cart is saved on this device — please retry.
            <button type="button" onClick={() => { setUpdateError(false); void retryCartSync?.(); }} className="spa-btn spa-btn--secondary" style={{ marginLeft: 12 }}>
              Retry
            </button>
          </div>
        )}

        {cart.length === 0 ? (
          <div className="spa-card spa-card--padded spa-empty">
            <span aria-hidden="true" className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-500">
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
                <path d="M13 5v2" /><path d="M13 17v2" /><path d="M13 11v2" />
              </svg>
            </span>
            <h2 className="spa-empty__title">Your cart is empty</h2>
            <p className="spa-empty__text">
              Find an event you love and add tickets — they will show up here.
            </p>
            <Link to="/events" className="spa-btn spa-btn--gradient">Browse Events</Link>
          </div>
        ) : (
          <div className="spa-card spa-card--padded">
            {verifyError && (
              <div className="spa-alert spa-alert--warning" role="alert">
                {verifyError}
                <button type="button" onClick={() => void runVerify()} className="spa-btn spa-btn--secondary" style={{ marginLeft: 12 }}>
                  Retry
                </button>
              </div>
            )}

            {priceChanges.length > 0 && (
              <div className="spa-alert spa-alert--warning" role="alert">
                <strong>Prices have changed since you added these tickets.</strong>
                <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                  {priceChanges.map((change) => (
                    <li key={String(change.ticketTierId)}>
                      {change.eventTitle}{change.tierName ? ` — ${change.tierName}` : ''}:{' '}
                      {formatMoney(change.cartPrice, change.cartCurrency || displayCurrency)} →{' '}
                      {formatMoney(change.serverPrice, change.serverCurrency || displayCurrency)} each.
                      You will be asked to confirm the new price at checkout.
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {mixedEvents && (
              <div className="spa-alert spa-alert--warning" role="alert">
                <strong>Checkout is one event at a time.</strong> Your cart has tickets for{' '}
                {groups.length} events. Remove the other event(s) below, complete this
                checkout, then come back for the rest.
              </div>
            )}

            {groups.map((group) => (
              <section key={String(group.eventId ?? group.title)} aria-label={group.title} style={{ marginBottom: 20 }}>
                <h2 style={{ margin: '0 0 4px', fontSize: '1rem', fontWeight: 700, overflowWrap: 'anywhere' }}>{group.title}</h2>
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {group.items.map((item, index) => {
                    const line = serverLine(item);
                    const unitPrice = line?.unitPrice ?? cartItemUnitPrice(item) ?? 0;
                    const rawDate = item.eventDate || item.event_date || '';
                    return (
                      <li key={item.id ?? `${cartItemTierId(item)}-${index}`}>
                        <CartItemRow
                          item={{
                            ticketTierId: String(cartItemTierId(item) ?? ''),
                            quantity: cartItemQuantity(item),
                            unitPrice,
                            eventTitle: cartItemTitle(item) || group.title,
                            eventDate: formatEventDate(rawDate, item.eventTimezone || item.timezone) || rawDate,
                            eventVenue: item.eventVenue || item.venue_name || '',
                            tierName: cartItemTierName(item) || 'Ticket',
                            currency: displayCurrency || item.currency || undefined,
                          }}
                          quantity={cartItemQuantity(item)}
                          maxQuantity={item.max_per_customer ?? item.maxPerCustomer ?? undefined}
                          note={line && !line.valid ? line.reason || 'Unavailable' : undefined}
                          isLoading={String(updatingTierId) === String(cartItemTierId(item))}
                          onQuantityChange={async (q) => {
                            setUpdatingTierId(cartItemTierId(item));
                            try { await updateQuantity(item, q); } catch { setUpdateError(true); } finally { setUpdatingTierId(null); }
                          }}
                          onRemove={async () => { try { await removeFromCart(item); } catch { setUpdateError(true); } }}
                        />
                      </li>
                    );
                  })}
                </ul>
                {mixedEvents && (
                  <button
                    type="button"
                    onClick={() => void removeAllForGroup(group)}
                    className="spa-btn spa-btn--secondary"
                    style={{ marginTop: 8 }}
                  >
                    Remove all tickets for {group.title}
                  </button>
                )}
              </section>
            ))}

            <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #E3E4E6' }}>
              {/* No Fees line: backend has no fee/tax line (subtotal ==
                  total); never invent one. One total, labelled
                  estimated until verified. */}
              <div aria-label="Order summary" className="cart-summary" style={{ fontSize: 14, color: '#444', marginBottom: 16, maxWidth: 360 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', fontWeight: 700 }}>
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{verify ? 'Total' : 'Estimated total'} ({itemCount} ticket{itemCount === 1 ? '' : 's'})</span>
                  <span style={{ minWidth: 0, overflowWrap: 'anywhere', textAlign: 'right' }}>{displayTotalLabel}</span>
                </div>
                {!verify && (
                  <p style={{ fontSize: 13, color: '#666', margin: '4px 0 0' }}>
                    Estimated — confirmed at checkout.
                  </p>
                )}
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  onClick={() => navigate('/checkout')}
                  className="spa-btn spa-btn--gradient"
                  disabled={verifying || mixedEvents || invalidItems.length > 0}
                >
                  Proceed to Checkout →
                </button>
                {clearCart && !confirmingClear && (
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(true)}
                    className="spa-btn spa-btn--secondary"
                  >
                    Clear cart
                  </button>
                )}
                {clearCart && confirmingClear && (
                  <span role="alertdialog" aria-label="Clear your cart?" style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <span style={{ fontSize: 14 }}>Remove all tickets?</span>
                    <button
                      type="button"
                      onClick={async () => {
                        setConfirmingClear(false);
                        try { await clearCart(); } catch { setUpdateError(true); }
                      }}
                      className="spa-btn spa-btn--secondary"
                    >
                      Yes, clear cart
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmingClear(false)}
                      className="spa-btn spa-btn--secondary"
                    >
                      Keep tickets
                    </button>
                  </span>
                )}
              </div>
              {mixedEvents && (
                <p style={{ fontSize: 13, color: '#666', marginTop: 8 }}>
                  Remove tickets for all but one event to continue.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default CartPage;
