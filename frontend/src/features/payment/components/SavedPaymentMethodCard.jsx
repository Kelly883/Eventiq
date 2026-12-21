import React from 'react';

const GATEWAY_LABELS = { paystack: 'Paystack', flutterwave: 'Flutterwave' };

export function methodTitle(method) {
  if (method.displayLabel) return method.displayLabel;
  const brand = method.brand ? `${method.brand} ` : '';
  return method.lastFour ? `${brand}•••• ${method.lastFour}` : (method.type || 'Payment method');
}

/**
 * One saved payment method (PaymentMethodResource shape).
 * With `onSelect` it renders as a radio option for checkout — only
 * chargeable methods are selectable; display-only ones explain why.
 * Without it, it's a settings row and `children` holds actions.
 */
export default function SavedPaymentMethodCard({ method, selected = false, onSelect, children }) {
  const chargeable = method.chargeable === true && !method.isExpired;
  const expiry = method.expiryMonth && method.expiryYear
    ? `Expires ${String(method.expiryMonth).padStart(2, '0')}/${method.expiryYear}`
    : null;

  const body = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 14 }}>{methodTitle(method)}</strong>
        <span style={{ fontSize: 12, color: '#666' }}>{GATEWAY_LABELS[method.gateway] ?? method.gateway}</span>
        {method.isDefault && <span style={badge('#ecfdf5', '#047857')}>Default</span>}
        {chargeable
          ? <span style={badge('#eef2ff', '#4338ca')}>Ready to pay</span>
          : <span style={badge('#f1f5f9', '#475569')}>Display only</span>}
        {method.isExpired && <span style={badge('#fffbeb', '#b45309')}>Expired</span>}
      </div>
      <div style={{ fontSize: 12, color: '#666', marginTop: 2 }}>
        {expiry}
        {!chargeable && (
          <span>{expiry ? ' · ' : ''}Can&apos;t be charged directly — pay with a new card and save it at checkout to enable one-click payment.</span>
        )}
      </div>
    </>
  );

  if (onSelect) {
    return (
      <label
        style={{
          display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12,
          border: `1px solid ${selected ? '#4f46e5' : '#e2e8f0'}`, borderRadius: 10,
          opacity: chargeable ? 1 : 0.65, cursor: chargeable ? 'pointer' : 'not-allowed',
        }}
      >
        <input
          type="radio"
          name="saved-payment-method"
          checked={selected}
          disabled={!chargeable}
          onChange={() => chargeable && onSelect(method)}
          aria-label={`Pay with ${methodTitle(method)}`}
          style={{ marginTop: 3 }}
        />
        <div style={{ minWidth: 0, flex: 1 }}>{body}</div>
      </label>
    );
  }

  return (
    <div style={{
      display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12,
      padding: 16, border: '1px solid #e2e8f0', borderRadius: 12, background: '#fff',
    }}>
      <div style={{ minWidth: 0, flex: '1 1 200px' }}>{body}</div>
      {children && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{children}</div>}
    </div>
  );
}

function badge(bg, color) {
  return {
    fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
    background: bg, color,
  };
}
