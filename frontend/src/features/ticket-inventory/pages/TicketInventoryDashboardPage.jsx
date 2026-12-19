import React, { useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useInventoryData } from '../hooks/useInventoryData';
import AdjustInventoryModal from './AdjustInventoryModal';
import InventorySummaryCard from '../components/InventorySummaryCard';
import InventoryTable from '../components/InventoryTable';
import InventoryExportButton from '../components/InventoryExportButton';
import LowStockAlert from '../components/LowStockAlert';
import { showToast } from '../../../lib/api';

const TicketInventoryDashboardPage = () => {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const { summary, tiers, loading, error, status, refetch } = useInventoryData(eventId);
  // null = modal closed; { targetId } = open (targetId may be null = first tier)
  const [adjustTarget, setAdjustTarget] = useState(null);

  if (loading && !summary) return <div className="p-6">Loading inventory...</div>;

  if (status === 401 || status === 403) {
    return (
      <div className="min-h-screen bg-slate-50 p-6 md:p-10">
        <div className="mx-auto max-w-7xl">
          <div className="bg-white p-8 rounded-xl border border-red-100 shadow-sm text-center">
            <h1 className="text-2xl font-bold text-red-600 mb-4">Access Denied</h1>
            <p className="text-slate-600 mb-6">You do not have permission to view the inventory for this event.</p>
            <button onClick={() => navigate(-1)} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors">← Go Back</button>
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
    await refetch();
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <Link to="/organizer/events" className="inline-flex items-center gap-2 text-sm font-medium text-[#999999] hover:text-[#333333] mb-2">← Back to Events</Link>
            <h1 className="text-3xl font-bold text-[#333333] tracking-tight" style={{ fontFamily: 'Inter, system-ui, sans-serif' }}>Ticket Inventory</h1>
            <p className="mt-1 text-sm text-[#999999]">Event ID: {eventId} • Adjust allocated stock per tier or pricing window</p>
          </div>
          <div className="flex gap-2">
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
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
              <InventorySummaryCard label="Total allocated" value={summary.totalCapacity} />
              <InventorySummaryCard label="Sold" value={summary.totalSold} />
              <InventorySummaryCard label="Available" value={summary.totalAvailable} />
              <InventorySummaryCard
                label="Utilization"
                value={summary.utilizationPercentage != null ? `${summary.utilizationPercentage}%` : null}
                hint={summary.lowStockTierCount ? `${summary.lowStockTierCount} tier(s) low on stock` : undefined}
              />
            </div>
          </>
        )}

        <h2 className="text-lg font-bold text-slate-800 mb-4">Detailed Inventory</h2>
        <InventoryTable tiers={tiers} onAdjust={(targetId) => setAdjustTarget({ targetId })} />
      </div>

      {adjustTarget && (
        <AdjustInventoryModal
          eventId={eventId}
          tiers={tiers}
          initialTargetId={adjustTarget.targetId}
          onClose={() => setAdjustTarget(null)}
          onAdjusted={handleAdjusted}
        />
      )}
    </div>
  );
};

export default TicketInventoryDashboardPage;
