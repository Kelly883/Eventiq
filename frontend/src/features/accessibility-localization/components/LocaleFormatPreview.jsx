import React from 'react';

export function formatDatePattern(date, pattern) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getFullYear());
  if (pattern === 'DD/MM/YYYY') return `${dd}/${mm}/${yyyy}`;
  if (pattern === 'YYYY-MM-DD') return `${yyyy}-${mm}-${dd}`;
  return `${mm}/${dd}/${yyyy}`;
}

/** Live examples of date/time/number/price under current locale settings.
 * numberFormat is the backend enum: 'period' (1,234.56) or 'comma' (1.234,56). */
export default function LocaleFormatPreview({
  dateFormat = 'MM/DD/YYYY',
  timeFormat = '12-hour',
  numberFormat = 'period',
  currency = 'USD',
  language = 'en',
  now = new Date(),
}) {
  const numberLocale = numberFormat === 'comma' ? 'de-DE' : 'en-US';
  let price;
  try {
    price = new Intl.NumberFormat(language || 'en', { style: 'currency', currency }).format(99.99);
  } catch {
    price = `${currency} 99.99`;
  }
  const rows = [
    ['Date', formatDatePattern(now, dateFormat)],
    ['Time', now.toLocaleTimeString(language || undefined, {
      hour: 'numeric', minute: '2-digit', hour12: timeFormat !== '24-hour',
    })],
    ['Number', new Intl.NumberFormat(numberLocale, {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(1234.56)],
    ['Price', price],
  ];
  return (
    <section aria-label="Locale format preview" className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="font-semibold text-slate-900">Format preview</h3>
      <dl className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-4">
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
            <dd className="min-w-0 break-words text-right text-sm text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
