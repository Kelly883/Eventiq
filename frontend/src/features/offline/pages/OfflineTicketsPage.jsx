import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useOfflineSync } from '../hooks/useOfflineSync';
import { OfflineTicketCard } from '../components/OfflineTicketCard';
import { relativeTime } from '../components/relativeTime';
import { formatUserDate } from '../../../lib/userPreferences';

/**
 * PRD 213: read-only cached tickets, grouped by event, rendered
 * only while offline (navigator.onLine is false) per the checklist.
 * Online, the page explains and links to the live ticket list and
 * sync settings instead of showing stale cached copies as current.
 */
const OfflineTicketsPage = () => {
  const { tickets, events, tiers, lastSyncedAt, isStale, cacheError } = useOfflineSync();
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  const groups = useMemo(() => {
    const eventById = new Map(events.map((e) => [String(e.id), e]));
    const byEvent = new Map();
    for (const ticket of tickets) {
      const key = String(ticket.eventId ?? 'unknown');
      if (!byEvent.has(key)) byEvent.set(key, { event: eventById.get(key) ?? null, tickets: [] });
      byEvent.get(key).tickets.push(ticket);
    }
    return [...byEvent.values()];
  }, [tickets, events]);
  const tierById = useMemo(() => new Map(tiers.map((t) => [String(t.id), t])), [tiers]);
  const synced = relativeTime(lastSyncedAt);
  // PRD 322: cached data older than 7 days is called out as outdated.
  const isOutdated = Boolean(lastSyncedAt)
    && Date.now() - new Date(lastSyncedAt).getTime() > 7 * 86400000;
  if (online) {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
        <header>
          <h1 className="text-2xl font-bold text-slate-900">Offline tickets</h1>
          <p className="mt-1 text-sm text-slate-500" role="status">
            You are online. Cached offline tickets are shown here only when
            you lose connection{synced ? ` (last synced ${synced})` : ''} — use your
            live tickets while online so you always see current status.
          </p>
          <p className="mt-2 text-sm font-medium text-slate-700" role="status">
            {tickets.length === 0
              ? '0 tickets cached on this device yet — sync while online before you travel.'
              : `${tickets.length} ticket${tickets.length === 1 ? '' : 's'} cached on this device for offline use.`}
          </p>
        </header>
        <div className="flex flex-wrap gap-3">
          <Link to="/my-tickets" className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700">
            View my tickets
          </Link>
          <Link to="/settings/offline-sync?sync=1" className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Sync offline tickets
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-bold text-slate-900">Offline tickets</h1>
        <p className="mt-1 text-sm text-slate-500" role="status">
          {online ? 'You are online. ' : 'You are offline. '}
          This is cached data{synced ? `, last synced ${synced}` : ''}, and may be out of date.
          {isStale && lastSyncedAt ? ' It is over 24 hours old — sync again while online to refresh it.' : ''}
        </p>
        {online && !isOutdated && (
          <Link to="/settings/offline-sync?sync=1" className="mt-2 inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700">
            Refresh
          </Link>
        )}
      </header>
      {cacheError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4" role="alert">
          <p className="min-w-0 text-sm font-medium text-red-900">{cacheError}</p>
          <Link to="/settings/offline-sync?sync=1" className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700">
            Sync Now
          </Link>
        </div>
      )}
      {isOutdated && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4" role="alert">
          <p className="text-sm font-medium text-amber-900">
            This data is outdated. Sync for the latest tickets.
          </p>
          <Link to="/settings/offline-sync?sync=1" className="inline-flex min-h-[44px] items-center rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white hover:bg-indigo-700">
            Sync Now
          </Link>
        </div>
      )}
      {groups.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
          No offline tickets available. Please sync first. No tickets are cached
          on this device yet. While online, turn on offline
          sync in <Link className="inline-flex min-h-[44px] items-center underline" to="/settings/offline-sync">offline sync settings</Link> and sync.
        </p>
      ) : groups.map(({ event, tickets: groupTickets }) => (
        <section key={String(event?.id ?? groupTickets[0]?.eventId)} aria-label={event?.name ?? 'Event'} className="space-y-3">
          <h2 className="text-lg font-semibold text-slate-900">
            {event?.name ?? 'Event'}
            {event?.startDate && <span className="ml-2 text-sm font-normal text-slate-500">{formatUserDate(event.startDate, { withTime: true, timeZone: event.timezone })}</span>}
          </h2>
          <div className="grid gap-3 md:grid-cols-2">
            {groupTickets.map((ticket) => (
              <OfflineTicketCard key={ticket.id} ticket={ticket} event={event}
                tier={ticket.ticketTierId ? tierById.get(String(ticket.ticketTierId)) ?? null : null}
                lastSyncedAt={lastSyncedAt} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};
export default OfflineTicketsPage;
