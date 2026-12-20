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
  const { cart, removeFromCart, updateQuantity } = useCartContext();
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState(null);
  const [verify, setVerify] = useState(null);
  const [initialLoading, setInitialLoading] = useState(true);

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
    <div className="spa-page">
      <div className="spa-container">
        <div className="spa-page__header">
          <h1 className="spa-page__title">Your Cart</h1>
        </div>

        {cart.length === 0 ? (
          <div className="spa-card spa-card--padded spa-empty">
            <div className="spa-empty__icon" aria-hidden="true">🛒</div>
            <h2 className="spa-empty__title">Cart is empty</h2>
            <p className="spa-empty__text">
              Your cart doesn't have any items. <Link to="/events">Browse events</Link> to add tickets to your cart.
            </p>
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
                <h3 style={{ margin: '0 0 4px', fontSize: '1rem', fontWeight: 700 }}>{group.title}</h3>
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
                          onQuantityChange={(q) => void updateQuantity(item, q)}
                          onRemove={() => void removeFromCart(item)}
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
              <p style={{ fontSize: 14, color: '#666', marginBottom: 16 }}>
                Total: {itemCount} ticket(s) · {formatMoney(displayTotal, displayCurrency)}
                {!verify && ' (estimated — confirmed at checkout)'}
              </p>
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
