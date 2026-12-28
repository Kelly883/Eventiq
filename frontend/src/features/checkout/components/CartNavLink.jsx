import React, { useId } from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useCartContext } from '../context/CartContext';
import { cartItemQuantity } from '../utils/checkoutFlow';
import './CartNavLink.css';

const TICKET_PATH =
  'M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z';

/**
 * Header cart link: ticket-stub icon + live item-count badge, no
 * visible word (Kelechi's choice 2026-12-26 — "Cart" as plain text
 * read as unfinished). Count is total ticket quantity, not distinct
 * lines (PRD 257). The accessible name stays "Cart" / "Cart, N
 * items" via aria-label; a `label` prop still overrides that name.
 * Renders without a CartProvider (context default is an empty cart)
 * so marketing headers/tests don't need the provider mounted.
 *
 * 3D treatment (Kelechi 2026-12-28): extruded back edge, indigo→
 * violet→rose gradient face, gloss highlight and bevel in the SVG;
 * perspective/hover-lift/depth shadow in CartNavLink.css, shared by
 * every surface rendering this component. Reduced-motion respected.
 */
const CartNavLink = ({ className, activeClassName, onClick, label, showLabel = false }) => {
  const { t } = useTranslation();
  const cartLabel = label ?? t('nav.cart', { defaultValue: 'Cart' });
  const { cart } = useCartContext() || {};
  const count = (Array.isArray(cart) ? cart : []).reduce(
    (sum, item) => sum + cartItemQuantity(item),
    0,
  );
  // Unique gradient/clip ids per instance: headers can render two
  // CartNavLinks (mobile + desktop) and duplicate ids would collide.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const gradientId = `cart-ticket-gradient-${uid}`;
  const clipId = `cart-ticket-clip-${uid}`;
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
        return `cart-3d-link relative ${display}min-h-[44px] min-w-[44px] items-center justify-center ${caller}${active}`;
      }}
    >
      <span className="cart-3d-stage">
        <svg
          data-testid="cart-ticket-icon"
          aria-hidden="true"
          focusable="false"
          width="28"
          height="28"
          viewBox="0 0 24 24"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#818cf8" />
              <stop offset="45%" stopColor="#4f46e5" />
              <stop offset="78%" stopColor="#7c3aed" />
              <stop offset="100%" stopColor="#e11d48" />
            </linearGradient>
            <clipPath id={clipId}>
              <path d={TICKET_PATH} />
            </clipPath>
          </defs>
          {/* Extruded back edge: the ticket's thickness, offset down-right. */}
          <path
            data-testid="cart-ticket-depth"
            d={TICKET_PATH}
            transform="translate(1.4 1.8)"
            fill="#312e81"
          />
          {/* Gradient face with a light bevel stroke. */}
          <path
            data-testid="cart-ticket-face"
            d={TICKET_PATH}
            fill={`url(#${gradientId})`}
            stroke="rgba(255,255,255,0.45)"
            strokeWidth="0.8"
          />
          {/* Gloss highlight sweeping the top of the face. */}
          <g clipPath={`url(#${clipId})`}>
            <path
              data-testid="cart-ticket-gloss"
              d="M-2 4 L26 -4 L26 3 L-2 12 Z"
              fill="rgba(255,255,255,0.28)"
            />
            <path d="M-2 20 L26 12 L26 26 L-2 26 Z" fill="rgba(30,27,75,0.22)" />
          </g>
          {/* Perforation stub line, punched-light against the face. */}
          <path
            d="M13 5v2M13 11v2M13 17v2"
            stroke="rgba(255,255,255,0.85)"
            strokeWidth="1.8"
          />
        </svg>
        {showLabel && <span className="ml-1.5 text-sm font-semibold">{cartLabel}</span>}
        {count > 0 && (
          <span
            data-testid="cart-count-badge"
            aria-hidden="true"
            className={`cart-3d-badge inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1 text-xs font-semibold leading-5 text-white ${showLabel ? 'relative ml-1.5 self-center' : 'absolute -right-2 -top-2'}`}
          >
            {count}
          </span>
        )}
      </span>
    </NavLink>
  );
};

export default CartNavLink;
