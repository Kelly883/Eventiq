// Price label for homepage event cards. Currency comes from the event
// (or its cheapest tier); when the API sends none we render the bare
// amount instead of inventing a currency. Mirrors events/EventCard.
const SYMBOLS = { NGN: '₦', USD: '$', EUR: '€', GBP: '£', GHS: '₵', KES: 'KSh', ZAR: 'R' };

export const eventCurrency = (event) =>
  event?.currency ||
  event?.ticket_tiers?.find((tier) => tier?.currency)?.currency ||
  null;

export const formatEventPrice = (event, price) => {
  if (price == null) return 'See tickets';
  const amount = Number(price).toLocaleString();
  const currency = eventCurrency(event);
  if (!currency) return amount;
  const symbol = SYMBOLS[String(currency).toUpperCase()] ?? `${String(currency).toUpperCase()} `;
  return `${symbol}${amount}`;
};
