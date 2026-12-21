import React from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCartContext } from '../context/CartContext';
import { cartItemQuantity } from '../utils/checkoutFlow';

/**
 * Header cart link with a live item-count badge (PRD 257). Count is
 * total ticket quantity, not distinct lines. Renders without a
 * CartProvider (context default is an empty cart) so marketing
 * headers/tests don't need the provider mounted.
 */
const CartNavLink = ({ className, activeClassName, onClick, label }) => {
  const { t } = useTranslation();
  const cartLabel = label ?? t('nav.cart', { defaultValue: 'Cart' });
  const { cart } = useCartContext() || {};
  const count = (Array.isArray(cart) ? cart : []).reduce(
    (sum, item) => sum + cartItemQuantity(item),
    0,
  );
  return (
    <NavLink
      to="/cart"
      onClick={onClick}
      aria-label={count > 0 ? `${cartLabel}, ${count} item${count === 1 ? '' : 's'}` : cartLabel}
      className={
        typeof className === 'function' || activeClassName
          ? ({ isActive }) =>
              `${typeof className === 'function' ? className({ isActive }) : className || ''}${
                isActive && activeClassName ? ` ${activeClassName}` : ''
              }`
          : className
      }
    >
      {cartLabel}
      {count > 0 && (
        <span
          data-testid="cart-count-badge"
          aria-hidden="true"
          className="ml-1 inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-indigo-600 px-1 text-xs font-semibold text-white"
        >
          {count}
        </span>
      )}
    </NavLink>
  );
};

export default CartNavLink;
