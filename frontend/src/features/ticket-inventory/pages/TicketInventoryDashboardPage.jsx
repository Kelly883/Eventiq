import React, { useEffect, useRef, useState } from 'react';
import { useParams, Link, useNavigate, useOutletContext } from 'react-router-dom';
import { useInventoryData } from '../hooks/useInventoryData';
import AdjustInventoryModal from './AdjustInventoryModal';
import InventorySummaryCard from '../components/InventorySummaryCard';
import InventoryTable from '../components/InventoryTable';
import InventoryExportButton from '../components/InventoryExportButton';
import LowStockAlert from '../components/LowStockAlert';
import InventoryAuditLog from '../components/InventoryAuditLog';
import { showToast } from '../../../lib/api';

const TicketInventoryDashboardPage = ({ initialAdjustOpen = false }) => {
  const { eventId } = useParams();
  const outletContext = useOutletContext();
  const eventTitle = outletContext?.event?.title || `Event #${eventId}`;
  const navigate = useNavigate();
  const { summary, tiers, loading, error, status, refetch } = useInventoryData(eventId);
  // null = modal closed; { targetId } = open (targetId may be null = first tier).
  // Direct /inventory/adjust route (PRD step 109) opens the modal on load.
  const [auditRefreshKey, setAuditRefreshKey] = useState(0);
  const [adjustTarget, setAdjustTarget] = useState(
    initialAdjustOpen ? { targetId: null } : null,
  );

  const closeAdjust = () => {
    setAdjustTarget(null);
    // Closing from the direct adjust route returns to the dashboard
    // URL so refresh/back do not reopen the modal.
    if (initialAdjustOpen) {
      navigate(`/organizer/events/${eventId}/inventory`, { replace: true });
    }
  };

  // PRD 300: a refetch failure keeps loaded inventory visible; toast
  // once per distinct error in addition to the inline banner below.
  const toastedRef = useRef(null);
  useEffect(() => {
    if (error && summary && toastedRef.current !== error) {
      toastedRef.current = error;
      showToast('Could not refresh inventory', error, 'error');
    }
  }, [error, summary]);

  if (loading && !summary) return <div className="p-6">Loading inventory...</div>;

  if (status === 401 || status === 403 || status === 404 || (error && !summary)) {
    const heading = status === 403
      ? 'Access Denied — only event organizers can manage inventory'
      : status === 404 ? 'Event not found'
      : status === 401 ? 'Session expired'
      : 'Something went wrong';
    const body = status === 403
      ? 'You do not have permission to view the inventory for this event.'
      : status === 404 ? 'This event may have been deleted or the link is incorrect.'
      : status === 401 ? 'Please log in again to continue.'
      : error;
    return (
      <div className="min-h-screen bg-slate-50 px-0 py-2 sm:p-6 md:p-10">
        <div className="mx-auto max-w-7xl">
          <div role="alert" className="bg-white p-6 sm:p-8 rounded-xl border border-red-100 shadow-sm text-center">
            <h1 className="text-2xl font-bold text-red-600 mb-4">{heading}</h1>
            <p className="text-slate-600 mb-6">{body}</p>
            <div className="flex flex-wrap justify-center gap-3">
              <button onClick={() => navigate(-1)} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors">← Go Back</button>
              {status === 404 && (
                <Link to="/organizer/events" className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">Back to events</Link>
              )}
              {status === 401 && (
                <Link to="/login" className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">Log in</Link>
              )}
              {!status && (
                <button type="button" onClick={() => refetch()} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">Retry</button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const handleAdjusted = async (result) => {
    showToast(
      'Inventory adjusted',
      result?.tierName
        ? `${result.tierName}: ${result.previousQuantity} → ${result.newQuantity}`
        : (result?.message ?? 'Adjustment saved.'),
      'success',
    );
    setAuditRefreshKey((k) => k + 1);
    await refetch();
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] px-0 py-2 sm:p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div className="min-w-0">
            <nav aria-label="Breadcrumb" className="mb-2 flex flex-wrap items-center gap-1.5 text-sm font-medium text-[#999999]">
              <Link to="/organizer/events" className="hover:text-[#333333]">Events</Link>
              <span aria-hidden="true">›</span>
              <Link to={`/organizer/events/${eventId}`} className="hover:text-[#333333]">{eventTitle}</Link>
              <span aria-hidden="true">›</span>
              <span aria-current="page" className="text-[#333333]">Inventory</span>
            </nav>
            <h1 className="text-3xl font-bold text-[#333333] tracking-tight break-words" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>Ticket Inventory</h1>
            <p className="mt-1 text-sm text-[#999999]">Event ID: {eventId} • Adjust allocated stock per tier or pricing window</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => refetch()} disabled={loading} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 text-sm font-semibold shadow-sm hover:bg-slate-50 disabled:opacity-50">
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
            <InventoryExportButton eventId={eventId} />
            <button type="button" onClick={() => setAdjustTarget({ targetId: null })} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#FF6B6B] text-white text-sm font-bold shadow-sm hover:bg-[#D94545] transition-colors">
              ⚙️ Adjust Inventory
            </button>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-[#E3E4E6] p-1.5 mb-6 shadow-sm flex flex-wrap gap-1">
          <Link to={`/organizer/events/${eventId}/ticketing`} className="px-4 py-2 rounded-lg text-sm font-medium text-[#333333] hover:bg-[#F7F8FA] border border-transparent">🎟️ Ticket Tiers</Link>
          <Link to={`/organizer/events/${eventId}/inventory`} className="px-4 py-2 rounded-lg text-sm font-semibold bg-[#FF6B6B] text-white shadow-sm" aria-current="page">📦 Inventory</Link>
          <Link to={`/organizer/events/${eventId}/pricing`} className="px-4 py-2 rounded-lg text-sm font-medium text-[#333333] hover:bg-[#F7F8FA] border border-transparent">💰 Pricing</Link>
          <Link to={`/organizer/events/${eventId}/edit`} className="px-4 py-2 rounded-lg text-sm font-medium text-[#333333] hover:bg-[#F7F8FA] border border-transparent">✎ Edit Event</Link>
          <span className="ml-auto hidden md:inline-flex items-center text-xs text-[#999999] px-2">Inventory = how many / adjustments</span>
        </div>

        {error && (
          <div role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}{' '}
            <button type="button" onClick={() => refetch()} className="font-semibold underline">Retry</button>
          </div>
        )}

        {summary && (
          <>
            <LowStockAlert count={summary.lowStockTierCount} />
            <div className="mb-6">
              <InventorySummaryCard
                totalCapacity={summary.totalCapacity}
                totalSold={summary.totalSold}
                totalAvailable={summary.totalAvailable}
                utilizationPercentage={summary.utilizationPercentage}
              />
              {summary.lowStockTierCount > 0 && (
                <p className="mt-2 text-xs text-slate-500">{summary.lowStockTierCount} tier(s) low on stock</p>
              )}
            </div>
          </>
        )}

        <h2 className="text-lg font-bold text-slate-800 mb-4">Detailed Inventory</h2>
        <InventoryTable tiers={tiers} loading={loading && tiers.length === 0}
          onAdjust={(targetId) => setAdjustTarget({ targetId })} />
        <div className="mt-6">
          <InventoryAuditLog eventId={eventId} tiers={tiers} refreshKey={auditRefreshKey} />
        </div>
      </div>

      {adjustTarget && (
        <AdjustInventoryModal
          eventId={eventId}
          tiers={tiers}
          initialTargetId={adjustTarget.targetId}
          eventCapacity={summary?.eventCapacity ?? null}
          onClose={closeAdjust}
          onAdjusted={handleAdjusted}
        />
      )}
    </div>
  );
};

export default TicketInventoryDashboardPage;
