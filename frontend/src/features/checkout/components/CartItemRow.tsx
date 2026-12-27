import React, { useId } from 'react';
// Never invent a currency: format with the known one, plain otherwise.
import { formatCurrency } from '../../../lib/currencyUtils';
import { formatMoney } from '../utils/checkoutFlow';

interface CartItem {
  readonly ticketTierId: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly eventTitle: string;
  readonly eventDate: string;
  readonly eventVenue: string;
  readonly tierName: string;
  readonly currency?: string;
}

interface CartItemRowProps {
  item: CartItem;
  quantity: number;
  onQuantityChange: (newQuantity: number) => void;
  onRemove: () => void;
  /** Disables quantity controls while a cart update is in flight. */
  isLoading?: boolean;
  maxQuantity?: number;
  note?: string;
}

const buttonBase =
  'inline-flex min-h-[44px] min-w-[44px] items-center justify-center p-2 rounded-md font-medium text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2';

const getDecrementClass = (quantity: number, isDisabled = false) =>
  quantity <= 1 || isDisabled
    ? `${buttonBase} bg-slate-100 text-slate-300 cursor-not-allowed`
    : `${buttonBase} bg-slate-50 text-slate-600 hover:bg-slate-100`;

const getIncrementClass = (quantity: number, isDisabled = false) =>
  quantity < 1 || isDisabled
    ? `${buttonBase} bg-slate-100 text-slate-300 cursor-not-allowed`
    : `${buttonBase} bg-slate-50 text-slate-600 hover:bg-slate-100`;

const CartItemRow: React.FC<CartItemRowProps> = ({
  item,
  quantity,
  onQuantityChange,
  onRemove,
  isLoading = false,
  maxQuantity,
  note,
}) => {
  const qtyId = `cart-item-quantity-${useId().replace(/:/g, '')}`;
  const handleIncrement = () => onQuantityChange(quantity + 1);
  const handleDecrement = () => {
    if (quantity <= 1) return;
    onQuantityChange(quantity - 1);
  };

  const lineTotal = quantity * item.unitPrice;
  const currency = item.currency || null;
  const money = (amount: number) =>
    currency ? formatCurrency(amount, currency) : formatMoney(amount, null);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-w-0 max-w-full px-3 py-3 sm:px-4 border-b last:border-0 bg-white">
      <div className="flex min-w-0 flex-1 basis-full items-start gap-1 sm:basis-auto sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1">
          <p className="break-words text-slate-800 text-sm font-medium tier-name">
            {item.tierName}
            {item.eventTitle && item.eventTitle !== item.tierName ? (
              <span className="font-normal text-slate-500"> — {item.eventTitle}</span>
            ) : null}
          </p>
          <p className="break-words text-slate-500 text-xs">
            {[item.eventDate, item.eventVenue].filter(Boolean).join(' · ')}
          </p>
          <p className="text-slate-500 text-xs">
            {money(item.unitPrice)} each
            {note ? <span className="block text-red-600">{note}</span> : null}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <button
          onClick={handleDecrement}
          disabled={quantity <= 1 || isLoading}
          aria-label={`Decrease ${item.tierName} quantity`}
          aria-controls={qtyId}
          className={getDecrementClass(quantity, isLoading)}
        >
          -
        </button>
        <span
          id={qtyId}
          role="status"
          className="text-slate-800 font-medium text-sm min-w-[30px] text-center"
          aria-live="polite"
        >
          {quantity}
        </span>
        <button
          onClick={handleIncrement}
          disabled={isLoading || (maxQuantity != null && quantity >= maxQuantity)}
          aria-label={`Increase ${item.tierName} quantity`}
          aria-controls={qtyId}
          className={getIncrementClass(quantity, isLoading)}
        >
          +
        </button>
      </div>

      {isLoading && (
        <span role="status" aria-label={`Updating ${item.tierName} quantity`} className="ml-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600" />
      )}
      <span className="ml-auto min-w-0 break-words text-right text-slate-900 font-medium text-sm tabular-nums sm:ml-0">
        {money(lineTotal)}
      </span>

      <button
        onClick={onRemove}
        disabled={isLoading}
        className="inline-flex min-h-[44px] shrink-0 items-center text-red-600 text-sm hover:text-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2 rounded-md px-2"
        aria-label={`Remove ${item.tierName} from cart`}
      >
        Remove
      </button>
    </div>
  );
};

export default CartItemRow;