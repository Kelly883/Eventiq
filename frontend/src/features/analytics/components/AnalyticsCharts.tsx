import React, { useMemo, useState } from 'react';
import {
  Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { formatCurrency } from '../../../lib/currencyUtils';
import type { TierPerformance } from '../types';

const COLORS = ['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#a855f7'];

export function MetricCardSkeleton() {
  return (
    <div className="w-full space-y-3 rounded-xl border border-slate-100 bg-white p-6" aria-hidden="true">
      <div className="h-3 w-1/2 animate-pulse rounded bg-slate-100" />
      <div className="h-7 w-3/4 animate-pulse rounded bg-slate-100" />
    </div>
  );
}
export function ChartSkeleton({ height = 300 }: { height?: number }) {
  return (
    <div role="status" aria-label="Loading chart" style={{ height }}
      className="flex w-full animate-pulse items-center justify-center rounded-xl border border-slate-100 bg-slate-50 text-xs text-slate-400">
      Loading chart…
    </div>
  );
}
export function TableRowSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-8 animate-pulse rounded bg-slate-100" />
      ))}
    </div>
  );
}
export const LoadingSkeletons = { MetricCardSkeleton, ChartSkeleton, TableRowSkeleton };

function ChartShell({ title, isLoading, error, empty, children }: {
  title: string; isLoading?: boolean; error?: string | null; empty?: boolean; children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0 rounded-xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
      <h3 className="mb-3 text-sm font-bold text-slate-800">{title}</h3>
      {isLoading ? <ChartSkeleton />
        : error ? <p role="alert" className="text-sm text-rose-600">{error}</p>
        : empty ? <p className="text-sm text-slate-500">No data in this range.</p>
        : children}
    </section>
  );
}

export interface SalesVelocityDataPoint {
  timestamp?: string; date?: string; bucket?: string;
  cumulativeSales?: number; ticketsSold?: number; tickets_sold?: number; netTickets?: number;
}

/** Cumulative tickets sold over time (computed from per-bucket sales). */
export function SalesVelocityChart({ dataPoints = [], granularity, isLoading, error }: {
  dataPoints?: SalesVelocityDataPoint[]; granularity?: string; isLoading?: boolean; error?: string | null;
}) {
  const data = useMemo(() => {
    let cumulative = 0;
    return dataPoints.map((point) => {
      cumulative = point.cumulativeSales ?? cumulative + (point.ticketsSold ?? point.tickets_sold ?? point.netTickets ?? 0);
      return { label: point.timestamp || point.date || point.bucket || '', cumulativeSales: cumulative };
    });
  }, [dataPoints]);
  return (
    <ChartShell title={`Sales velocity${granularity ? ` (${granularity})` : ''}`}
      isLoading={isLoading} error={error} empty={data.length === 0}>
      <ResponsiveContainer width="100%" height={300}>
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="label" tick={{ fontSize: 11 }} />
          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
          <Tooltip />
          <Line type="monotone" dataKey="cumulativeSales" name="Cumulative tickets" stroke={COLORS[0]} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </ChartShell>
  );
}

/** Net revenue by ticket tier; one chart per currency (never summed). */
export function RevenueBreakdownChart({ tierData = [], isLoading, error }: {
  tierData?: TierPerformance[]; isLoading?: boolean; error?: string | null;
}) {
  const byCurrency = useMemo(() => {
    const groups = new Map<string, TierPerformance[]>();
    tierData.forEach((tier) => groups.set(tier.currency, [...(groups.get(tier.currency) ?? []), tier]));
    return [...groups.entries()];
  }, [tierData]);
  return (
    <ChartShell title="Revenue by ticket tier" isLoading={isLoading} error={error} empty={tierData.length === 0}>
      {byCurrency.map(([currency, tiers]) => (
        <div key={currency}>
          {byCurrency.length > 1 && <h4 className="text-xs font-semibold text-slate-400">{currency}</h4>}
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={tiers.map((t) => ({ name: t.name, revenue: t.net }))}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="name" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={(v: number) => formatCurrency(v, currency)} width={90} />
              <Tooltip formatter={(v) => formatCurrency(Number(v ?? 0), currency)} />
              <Bar dataKey="revenue" name="Net revenue">
                {tiers.map((tier, i) => <Cell key={`${tier.tier_id}-${i}`} fill={COLORS[i % COLORS.length]} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ))}
    </ChartShell>
  );
}

export function SalesDistributionChart({ distributionData = [], isLoading, error }: {
  distributionData?: Array<{ label: string; value: number }>; isLoading?: boolean; error?: string | null;
}) {
  const data = distributionData.filter((d) => d.value > 0);
  return (
    <ChartShell title="Sales distribution" isLoading={isLoading} error={error} empty={data.length === 0}>
      <ResponsiveContainer width="100%" height={300}>
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="label" outerRadius={100} label>
            {data.map((entry, i) => <Cell key={entry.label} fill={COLORS[i % COLORS.length]} />)}
          </Pie>
          <Tooltip />
          <Legend />
        </PieChart>
      </ResponsiveContainer>
    </ChartShell>
  );
}

/**
 * Conversion funnel. The backend does not track page views, so with no
 * view data this renders an honest "not tracked" state, never invented
 * funnel numbers.
 */
export function ConversionFunnelChart({ pageViews, ticketPageViews, purchases, isLoading }: {
  pageViews?: number | null; ticketPageViews?: number | null; purchases?: number | null; isLoading?: boolean;
}) {
  if (isLoading) return <ChartShell title="Conversion funnel" isLoading><span /></ChartShell>;
  if (pageViews == null && ticketPageViews == null) {
    return (
      <ChartShell title="Conversion funnel" empty={false}>
        <p className="text-sm text-slate-500">
          Page views are not tracked yet{purchases != null ? ` — ${purchases} purchase${purchases === 1 ? '' : 's'} recorded` : ''}.
        </p>
      </ChartShell>
    );
  }
  const stages = [
    { label: 'Page views', value: pageViews ?? 0 },
    { label: 'Ticket page views', value: ticketPageViews ?? 0 },
    { label: 'Purchases', value: purchases ?? 0 },
  ];
  const max = Math.max(...stages.map((s) => s.value), 1);
  return (
    <ChartShell title="Conversion funnel" empty={false}>
      <ol className="space-y-3">
        {stages.map((stage, i) => {
          const previous = i > 0 ? stages[i - 1].value : null;
          const dropOff = previous && previous > 0 ? Math.round((1 - stage.value / previous) * 100) : null;
          return (
            <li key={stage.label}>
              <div className="flex justify-between text-sm">
                <span className="font-medium text-slate-700">{stage.label}</span>
                <span className="text-slate-500">
                  {stage.value.toLocaleString()}{dropOff != null ? ` (${dropOff}% drop-off)` : ''}
                </span>
              </div>
              <div className="mt-1 h-4 rounded bg-slate-100" aria-hidden="true">
                <div className="h-4 rounded" style={{ width: `${(stage.value / max) * 100}%`, backgroundColor: COLORS[i] }} />
              </div>
            </li>
          );
        })}
      </ol>
    </ChartShell>
  );
}

export interface TransactionRow {
  timestamp?: string; bucket?: string; tier?: string; name?: string;
  price?: number; net?: number; gross?: number; currency?: string;
  buyerEmail?: string; email?: string; source?: string;
  [key: string]: unknown;
}

const PAGE_SIZE = 50;

/**
 * Transaction table with client sorting/filtering and windowed rendering
 * (50 rows at a time, "Show more" extends) so 10k rows stay responsive.
 */
export function TransactionTable({ transactions = [], isLoading, error, onSort, onFilter }: {
  transactions?: TransactionRow[]; isLoading?: boolean; error?: string | null;
  onSort?: (key: string, direction: 'asc' | 'desc') => void;
  onFilter?: (query: string) => void;
}) {
  const [sortKey, setSortKey] = useState<string>('timestamp');
  const [direction, setDirection] = useState<'asc' | 'desc'>('desc');
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(PAGE_SIZE);

  const rows = useMemo(() => {
    const normalized = transactions.map((t) => ({
      timestamp: t.timestamp || t.bucket || '',
      tier: t.tier || t.name || '',
      price: t.price ?? t.net ?? t.gross ?? null,
      currency: t.currency || 'NGN',
      buyerEmail: t.buyerEmail || t.email || '',
      source: t.source || '',
    }));
    const filtered = query
      ? normalized.filter((r) => Object.values(r).join(' ').toLowerCase().includes(query.toLowerCase()))
      : normalized;
    return [...filtered].sort((a, b) => {
      const av = a[sortKey as keyof typeof a]; const bv = b[sortKey as keyof typeof b];
      const cmp = typeof av === 'number' && typeof bv === 'number'
        ? av - bv : String(av ?? '').localeCompare(String(bv ?? ''));
      return direction === 'asc' ? cmp : -cmp;
    });
  }, [transactions, query, sortKey, direction]);

  const toggleSort = (key: string) => {
    const next = sortKey === key && direction === 'desc' ? 'asc' : 'desc';
    setSortKey(key); setDirection(next); setVisible(PAGE_SIZE);
    onSort?.(key, next);
  };
  const columns: Array<[string, string]> = [
    ['timestamp', 'Timestamp'], ['tier', 'Ticket tier'], ['price', 'Price'],
    ['buyerEmail', 'Buyer email'], ['source', 'Source'],
  ];
  return (
    <section aria-label="Transactions" className="min-w-0 rounded-xl border border-slate-100 bg-white p-4 sm:p-5 shadow-sm">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-bold text-slate-800">Transactions ({rows.length})</h3>
        <label className="text-xs text-slate-500">
          Filter{' '}
          <input type="search" value={query} aria-label="Filter transactions"
            className="rounded-lg border border-slate-200 px-2 py-1 text-sm"
            onChange={(e) => { setQuery(e.target.value); setVisible(PAGE_SIZE); onFilter?.(e.target.value); }} />
        </label>
      </div>
      {isLoading ? <TableRowSkeleton />
        : error ? <p role="alert" className="text-sm text-rose-600">{error}</p>
        : rows.length === 0 ? <p className="text-sm text-slate-500">No transactions match.</p>
        : (
          <>
            <div className="max-w-full overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-xs uppercase tracking-wider text-slate-400">
                    {columns.map(([key, label]) => (
                      <th key={key} className="py-2 pr-4 font-semibold"
                        aria-sort={sortKey === key ? (direction === 'asc' ? 'ascending' : 'descending') : undefined}>
                        <button type="button" onClick={() => toggleSort(key)}>
                          {label}{sortKey === key ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, visible).map((row, i) => (
                    <tr key={`${row.timestamp}-${row.tier}-${i}`} className="border-b border-slate-50 text-slate-700">
                      <td className="py-2 pr-4">{row.timestamp || '—'}</td>
                      <td className="py-2 pr-4">{row.tier || '—'}</td>
                      <td className="py-2 pr-4">{row.price != null ? formatCurrency(row.price, row.currency) : '—'}</td>
                      <td className="py-2 pr-4">{row.buyerEmail || '—'}</td>
                      <td className="py-2">{row.source || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {visible < rows.length && (
              <button type="button" className="mt-3 text-sm font-medium text-indigo-700"
                onClick={() => setVisible((v) => v + PAGE_SIZE)}>
                Show more ({rows.length - visible} remaining)
              </button>
            )}
          </>
        )}
    </section>
  );
}

export interface FilterPanelProps {
  startDate?: string; endDate?: string;
  tiers?: Array<{ id: string | number; name: string }>;
  pricingWindows?: Array<{ id: string | number; window_name?: string; name?: string }>;
  selectedTierIds?: Array<string | number>;
  selectedPricingWindowId?: string | number | '';
  onDateRangeChange?: (range: { startDate: string; endDate: string }) => void;
  onTierChange?: (ids: Array<string | number>) => void;
  onPricingWindowChange?: (id: string) => void;
  onClearFilters?: () => void;
}

export function FilterPanel({
  startDate = '', endDate = '', tiers = [], pricingWindows = [],
  selectedTierIds = [], selectedPricingWindowId = '',
  onDateRangeChange, onTierChange, onPricingWindowChange, onClearFilters,
}: FilterPanelProps) {
  const toggleTier = (id: string | number, checked: boolean) => {
    onTierChange?.(checked ? [...selectedTierIds, id] : selectedTierIds.filter((t) => String(t) !== String(id)));
  };
  return (
    <aside aria-label="Analytics filters" className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm lg:sticky lg:top-6">
      <h3 className="mb-3 text-sm font-bold text-slate-800">Filters</h3>
      <div className="space-y-4">
        <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
          Start date
          <input type="date" aria-label="Filter start date" value={startDate} max={endDate || undefined}
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
            onChange={(e) => e.target.value && onDateRangeChange?.({ startDate: e.target.value, endDate })} />
        </label>
        <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
          End date
          <input type="date" aria-label="Filter end date" value={endDate} min={startDate || undefined}
            className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
            onChange={(e) => e.target.value && onDateRangeChange?.({ startDate, endDate: e.target.value })} />
        </label>
        {tiers.length > 0 && (
          <fieldset>
            <legend className="text-xs font-semibold uppercase tracking-wider text-slate-500">Ticket tiers</legend>
            {tiers.map((tier) => (
              <label key={tier.id} className="mt-1 flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox"
                  checked={selectedTierIds.some((id) => String(id) === String(tier.id))}
                  onChange={(e) => toggleTier(tier.id, e.target.checked)} />
                {tier.name}
              </label>
            ))}
          </fieldset>
        )}
        {pricingWindows.length > 0 && (
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500">
            Pricing window
            <select aria-label="Pricing window filter" value={selectedPricingWindowId}
              className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm"
              onChange={(e) => onPricingWindowChange?.(e.target.value)}>
              <option value="">All windows</option>
              {pricingWindows.map((win) => (
                <option key={win.id} value={win.id}>{win.window_name || win.name || `Window #${win.id}`}</option>
              ))}
            </select>
          </label>
        )}
        <button type="button" onClick={onClearFilters}
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700">
          Clear Filters
        </button>
      </div>
    </aside>
  );
}
