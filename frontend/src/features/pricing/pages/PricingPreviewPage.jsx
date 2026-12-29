import React, { useCallback, useEffect, useMemo } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import Skeleton from '../../../components/Skeleton';
import { usePricingPreview } from '../hooks/usePricingPreview';
import PricingPreviewTimeline from '../components/PricingPreviewTimeline';
import {
  PRICE_SOURCE_LABELS,
  effectiveTierPrice,
  formatDateRange,
  formatLocalDateTime,
  formatPrice,
  windowStatus,
  windowTierName,
} from '../utils';

const STATUS_STYLES = {
  live: 'bg-[#4ECDC4]/10 border-[#4ECDC4]/30 text-[#1F7A72]',
  scheduled: 'bg-[#FFDA6B]/20 border-[#FFDA6B]/50 text-[#7A5C00]',
  ended: 'bg-white border-[#E3E4E6] text-[#999999]',
  inactive: 'bg-white border-[#E3E4E6] text-[#999999]',
  sold_out: 'bg-[#dc2626]/10 border-[#4f46e5]/30 text-[#b91c1c]',
  deleted: 'bg-white border-[#E3E4E6] text-[#B3B3B3]',
  unknown: 'bg-white border-[#E3E4E6] text-[#999999]',
};

/**
 * Pricing preview — /organizer/events/:eventId/pricing/preview
 * A real nested route rendered as a modal over the pricing config page:
 * it deep-links and refreshes, browser back returns to the config page,
 * and Esc / backdrop / close navigate back to the config page explicitly
 * (so a cold deep link still lands somewhere sensible).
 *
 * Data comes from GET /organizer/events/{id}/pricing/preview; the event
 * itself comes from the layout outlet context (no duplicate fetch).
 */
const PricingPreviewPage = () => {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const outletContext = useOutletContext() || {};
  const event = outletContext.event || null;
  const configPath = `/organizer/events/${eventId}/pricing`;

  const { preview, loading, error, refetch } = usePricingPreview(eventId);

  const close = useCallback(() => navigate(configPath), [navigate, configPath]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const windows = useMemo(() => preview?.windows || [], [preview]);
  // Prefer tiers annotated by the preview endpoint; fall back to the
  // event's tiers from layout context.
  const tiers = useMemo(() => {
    if (preview?.tiers?.length) return preview.tiers;
    const t = event?.ticket_tiers || event?.ticketTiers || [];
    return Array.isArray(t) ? t : [];
  }, [preview, event]);

  const tierRows = useMemo(
    () =>
      tiers.map((tier) => {
        // Trust backend-annotated effective price/source when present;
        // otherwise derive from the checkout precedence contract.
        const backendPrice = tier.effective_price ?? tier.current_price ?? null;
        const backendSource = tier.price_source ?? tier.effective_price_source ?? null;
        const derived = effectiveTierPrice(tier, windows);
        const appliedWindow =
          tier.applied_window || tier.active_window || tier.pricing_window || derived.window;
        return {
          tier,
          price: backendPrice != null ? Number(backendPrice) : derived.price,
          source: backendSource || derived.source,
          window: appliedWindow,
        };
      }),
    [tiers, windows],
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Pricing preview">
      <button
        type="button"
        aria-label="Close preview"
        onClick={close}
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
      />
      <div className="relative w-full max-w-2xl bg-white rounded-2xl shadow-xl border border-[#E3E4E6] max-h-[90vh] overflow-auto">
        <div className="sticky top-0 bg-white border-b border-[#E3E4E6] px-4 sm:px-6 py-4 flex items-center justify-between gap-3 rounded-t-2xl z-10">
          <div>
            <h2 className="text-lg font-bold text-[#333333]">Pricing Preview</h2>
            <p className="text-xs text-[#999999]">
              Event ID: {eventId}
              {event?.title ? ` • ${event.title}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            className="h-8 w-8 inline-flex items-center justify-center rounded-full border border-[#E3E4E6] bg-[#F7F8FA] text-[#333333] hover:bg-white"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="p-4 sm:p-6">
          {loading ? (
            <div className="space-y-4" aria-label="Loading pricing preview">
              <Skeleton variant="card" count={1} />
              <Skeleton variant="table" count={2} />
            </div>
          ) : error ? (
            <div className="text-center py-8" role="alert">
              <p className="text-sm font-semibold text-[#333333]">
                {error?.response?.status === 403
                  ? 'Access Denied'
                  : error?.response
                    ? 'Could not load pricing preview'
                    : 'Unable to load preview'}
              </p>
              <p className="mt-1 text-sm text-[#999999]">
                {error?.response?.status === 403
                  ? 'You do not own this event.'
                  : error?.response?.status === 404
                    ? 'Event not found.'
                    : !error?.response
                      ? 'Unable to connect. Please check your internet and try again.'
                      : 'Something went wrong while loading the preview. Please try again later.'}
              </p>
              <div className="mt-4 flex justify-center gap-3">
                <button
                  type="button"
                  onClick={refetch}
                  className="px-4 py-2 rounded-lg bg-[#4f46e5] text-white text-sm font-semibold hover:bg-[#4338ca]"
                >
                  Retry
                </button>
                <button
                  type="button"
                  onClick={close}
                  className="px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm"
                >
                  Close
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="bg-[#F7F8FA] rounded-xl border border-[#E3E4E6] p-4 mb-4">
                <h3 className="text-sm font-semibold text-[#333333]">{event?.title || `Event ${eventId}`}</h3>
                <p className="text-xs text-[#999999] mt-1">
                  {event?.venue_name || event?.venueName || 'No venue'} •{' '}
                  {formatLocalDateTime(event?.start_datetime || event?.start_date || event?.startDate)}
                </p>
                <span className="mt-2 inline-flex px-2 py-1 rounded text-xs font-medium bg-white border border-[#E3E4E6] text-[#999999]">
                  Preview as buyer will see it
                </span>
              </div>

              <div className="rounded-xl border border-[#E3E4E6] bg-white p-4 mb-4">
                <h3 className="text-sm font-semibold text-[#333333]">How the price is decided</h3>
                <p className="mt-1 text-xs text-[#999999]">
                  At checkout, an active pricing window inside its dates wins first, then the
                  early-bird price (until its end date), then the base tier price.
                </p>
              </div>

              {tierRows.length > 0 && (
                <div className="space-y-3 mb-6">
                  <h3 className="text-sm font-semibold text-[#333333]">Effective prices now</h3>
                  {tierRows.map(({ tier, price, source, window: applied }) => (
                    <div key={tier.id} className="border border-[#E3E4E6] rounded-lg p-4 bg-white">
                      <div className="flex flex-wrap justify-between items-start gap-4">
                        <div>
                          <p className="text-sm font-semibold text-[#333333]">{tier.name}</p>
                          <p className="text-xs text-[#999999] mt-1">
                            Base: {formatPrice(tier.price, tier.currency || 'NGN')}
                            {tier.early_bird_price != null
                              ? ` • Early bird: ${formatPrice(tier.early_bird_price, tier.currency || 'NGN')}${
                                  tier.early_bird_end_date
                                    ? ` until ${formatLocalDateTime(tier.early_bird_end_date)}`
                                    : ''
                                }`
                              : ''}
                          </p>
                          <p className="text-xs text-[#999999] mt-1">
                            {source === 'window' && applied
                              ? `Window "${applied.window_name}" is live and overrides the other prices.`
                              : source === 'early_bird'
                                ? 'No live window, so the early-bird price applies.'
                                : 'No live window or early-bird price, so the base price applies.'}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-base font-bold text-[#333333]">
                            {formatPrice(price, tier.currency || 'NGN')}
                          </p>
                          <span className="mt-1 inline-flex px-2 py-0.5 rounded text-xs border bg-[#4f46e5]/10 border-[#4f46e5]/30 text-[#4338ca]">
                            {PRICE_SOURCE_LABELS[source] || source}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <h3 className="text-sm font-semibold text-[#333333] mb-3">Pricing windows</h3>
              {windows.length === 0 ? (
                <div className="text-center py-8 border border-dashed border-[#D1D2D4] rounded-xl bg-[#F7F8FA]">
                  <p className="text-sm font-medium text-[#333333]">No pricing windows configured</p>
                  <p className="text-xs text-[#999999] mt-1">
                    Buyers will see early-bird or base tier prices.
                  </p>
                </div>
              ) : tiers.length > 0 ? (
                <div className="space-y-4">
                  {tiers.map((tier) => (
                    <PricingPreviewTimeline key={tier.id} tier={tier} windows={windows} />
                  ))}
                </div>
              ) : (
                <div className="space-y-3">
                  {windows.map((win) => {
                    const status = windowStatus(win);
                    return (
                      <div key={win.id} className="border border-[#E3E4E6] rounded-lg p-4 bg-white">
                        <div className="flex flex-wrap justify-between items-start gap-4">
                          <p className="text-sm font-semibold text-[#333333]">
                            {win.window_name || `Window #${win.id}`}
                          </p>
                          <span className={`text-xs px-2 py-1 rounded border ${STATUS_STYLES[status.key] || STATUS_STYLES.unknown}`}>
                            {status.label}
                          </span>
                        </div>
                        <p className="text-xs text-[#999999] mt-1">
                          {windowTierName(win, tiers)} • {formatDateRange(win.start_date_time, win.end_date_time)}
                        </p>
                        <p className="text-xs text-[#999999] mt-1">
                          Price: {formatPrice(win.price)}
                          {win.quantity_limit != null
                            ? ` • Sold: ${win.quantity_sold ?? 0} / ${win.quantity_limit}`
                            : ` • Sold: ${win.quantity_sold ?? 0}`}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={close}
                  className="flex-1 min-w-0 inline-flex items-center justify-center px-4 py-2 rounded-lg bg-[#4f46e5] text-white text-sm font-semibold hover:bg-[#4338ca]"
                >
                  ← Back to Pricing Config
                </button>
                <Link
                  to={`/organizer/events/${eventId}/ticketing`}
                  className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium hover:bg-[#F7F8FA]"
                >
                  Ticket Tiers
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default PricingPreviewPage;
