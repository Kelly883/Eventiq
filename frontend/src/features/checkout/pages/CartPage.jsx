import React, { useState, useEffect, useCallback } from 'react';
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
  const priceChanges = detectPriceChanges(cart, verify);
  const invalidItems = verify?.items.filter((i) => !i.valid) || [];

  const runVerify = useCallback(async () => {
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
      setVerify(result);
      setVerifyError(
        result && !result.valid
          ? 'Some cart items are unavailable. Please review the items below before checkout.'
          : null,
      );
    } catch {
      setVerify(null);
      setVerifyError('We could not verify prices and availability just now. You can retry, or continue — prices are re-checked at checkout.');
    } finally {
      setVerifying(false);
      setInitialLoading(false);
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

  return (
    <div className="spa-page cart-page">
      <div className="spa-container">
        <div className="spa-page__header">
          <h1 className="spa-page__title">Your Cart</h1>
        </div>

        {cartCorrupted && (
          <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
            We had trouble loading your cart. Your saved cart could not be read — clear it to start again.
            <button type="button" onClick={() => void clearCart?.()} className="spa-btn spa-btn--secondary" style={{ marginLeft: 12, padding: '4px 12px', fontSize: 12 }}>
              Clear Cart
            </button>
          </div>
        )}
        {(cartSyncError || updateError) && (
          <div className="spa-alert spa-alert--warning" role="alert" style={{ marginBottom: 16 }}>
            We could not update your cart. Your cart is saved on this device — please retry.
            <button type="button" onClick={() => { setUpdateError(false); void retryCartSync?.(); }} className="spa-btn spa-btn--secondary" style={{ marginLeft: 12, padding: '4px 12px', fontSize: 12 }}>
              Retry
            </button>
          </div>
        )}

        {cart.length === 0 ? (
          <div className="spa-card spa-card--padded spa-empty">
            <div className="spa-empty__icon" aria-hidden="true">🛒</div>
            <h2 className="spa-empty__title">Your cart is empty</h2>
            <p className="spa-empty__text">
              Your cart doesn't have any items yet. Browse events to add tickets to your cart.
            </p>
            <Link to="/events" className="spa-btn spa-btn--primary">Browse Events</Link>
            <button type="button" className="spa-btn spa-btn--secondary" disabled style={{ marginLeft: 8 }}>
              Proceed to Checkout
            </button>
          </div>
        ) : (
          <div className="spa-card spa-card--padded">
            <h2 style={{ margin: '0 0 16px', fontSize: '1.125rem', fontWeight: 700 }}>Cart Items</h2>

            {verifyError && (
              <div className="spa-alert spa-alert--warning" role="alert">
                {verifyError}
                <button type="button" onClick={() => void runVerify()} className="spa-btn spa-btn--secondary" style={{ marginLeft: 12, padding: '4px 12px', fontSize: 12 }}>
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

            <p style={{ fontSize: 14, color: '#666', marginBottom: 16 }}>
              <strong>Items: {itemCount}</strong>
              <span style={{ marginLeft: 8, color: '#999' }}>{itemCount === 1 ? 'item' : 'items'}</span>
              {verifying && <span style={{ marginLeft: 8 }} role="status">Verifying prices…</span>}
            </p>

            {groups.map((group) => (
              <section key={String(group.eventId ?? group.title)} aria-label={group.title} style={{ marginBottom: 20 }}>
                <h3 style={{ margin: '0 0 4px', fontSize: '1rem', fontWeight: 700, overflowWrap: 'anywhere' }}>{group.title}</h3>
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {group.items.map((item, index) => {
                    const line = serverLine(item);
                    const unitPrice = line?.unitPrice ?? cartItemUnitPrice(item) ?? 0;
                    return (
                      <li key={item.id ?? `${cartItemTierId(item)}-${index}`}>
                        <CartItemRow
                          item={{
                            ticketTierId: String(cartItemTierId(item) ?? ''),
                            quantity: cartItemQuantity(item),
                            unitPrice,
                            eventTitle: cartItemTitle(item) || group.title,
                            eventDate: item.eventDate || item.event_date || '',
                            eventVenue: item.eventVenue || item.venue_name || '',
                            tierName: cartItemTierName(item) || cartItemTitle(item) || 'Ticket',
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
                    onClick={() => group.items.forEach((item) => void removeFromCart(item))}
                    className="spa-btn spa-btn--secondary"
                    style={{ marginTop: 8, padding: '4px 12px', fontSize: 12 }}
                  >
                    Remove all tickets for {group.title}
                  </button>
                )}
              </section>
            ))}

            <div style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid #E3E4E6' }}>
              <div aria-label="Order summary" className="cart-summary" style={{ fontSize: 14, color: '#444', marginBottom: 16, maxWidth: 360 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <span>Subtotal ({itemCount} ticket{itemCount === 1 ? '' : 's'})</span>
                  <span>{formatMoney(displayTotal, displayCurrency)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                  <span>Fees</span>
                  {/* Backend price_breakdown has no fee/tax line (subtotal == total); never invent one. */}
                  <span>{formatMoney(0, displayCurrency)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', fontWeight: 700, borderTop: '1px solid #E3E4E6', paddingTop: 8, marginTop: 8 }}>
                  <span>Total</span>
                  <span>{formatMoney(displayTotal, displayCurrency)}{!verify && ' (estimated — confirmed at checkout)'}</span>
                </div>
              </div>
              <button
                onClick={() => navigate('/checkout')}
                className="spa-btn spa-btn--primary"
                disabled={verifying || mixedEvents || invalidItems.length > 0}
              >
                Proceed to Checkout →
              </button>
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
