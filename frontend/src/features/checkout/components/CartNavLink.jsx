import React from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCartContext } from '../context/CartContext';
import { cartItemQuantity } from '../utils/checkoutFlow';

/**
 * Header cart link: ticket-stub icon + live item-count badge, no
 * visible word (Kelechi's choice 2026-12-26 — "Cart" as plain text
 * read as unfinished). Count is total ticket quantity, not distinct
 * lines (PRD 257). The accessible name stays "Cart" / "Cart, N
 * items" via aria-label; a `label` prop still overrides that name.
 * Renders without a CartProvider (context default is an empty cart)
 * so marketing headers/tests don't need the provider mounted.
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
      className={({ isActive }) => {
        const caller =
          typeof className === 'function'
            ? className({ isActive })
            : className || '';
        const active = isActive && activeClassName ? ` ${activeClassName}` : '';
        // Caller display utilities own visibility: a merged Tailwind
        // inline-flex here used to override lg:hidden /
        // .app-header-cart-mobile{display:none}, showing two cart
        // icons on desktop. Only add inline-flex when the caller
        // sets no display of its own. >=44px tap target regardless.
        const callerSetsDisplay =
          /(^|\s)(hidden|inline-flex|flex|block|inline-block|inline|grid|app-header-cart-mobile)(\s|$)/.test(caller) ||
          /:(hidden|inline-flex|flex|block|inline-block)(\s|$)/.test(caller);
        const display = callerSetsDisplay ? '' : 'inline-flex ';
        return `relative ${display}min-h-[44px] min-w-[44px] items-center justify-center ${caller}${active}`;
      }}
    >
      <span className="relative inline-flex">
        <svg
          data-testid="cart-ticket-icon"
          aria-hidden="true"
          focusable="false"
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
          <path d="M13 5v2" />
          <path d="M13 17v2" />
          <path d="M13 11v2" />
        </svg>
        {count > 0 && (
          <span
            data-testid="cart-count-badge"
            aria-hidden="true"
            className="absolute -right-2 -top-2 inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-indigo-600 px-1 text-xs font-semibold leading-5 text-white"
          >
            {count}
          </span>
        )}
      </span>
    </NavLink>
  );
};

export default CartNavLink;
