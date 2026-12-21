import React, { useState } from 'react';
import { formatPrice } from '../utils';
import PricingWindowCard from './PricingWindowCard.jsx';

/**
 * One ticket category (tier) with base price and its pricing windows in a
 * collapsible section. "Add Window" asks the parent to open the form
 * preset to this category.
 */
const CategoryCard = ({ category, tier, windows = [], loading = false, error = null, busyWindowId, onAddWindow, onEditWindow, onToggleActive, onDeleteWindow, onRestoreWindow, defaultExpanded = true }) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const cat = category || tier || {};
  if (loading) return <div className="category-card" role="status" aria-label="Loading ticket category">Loading…</div>;
  if (error) return <div className="category-card" role="alert">{typeof error === 'string' ? error : 'Could not load category.'}</div>;
  const own = windows.filter((w) => String(w.ticket_category_id) === String(cat.id));
  return (
    <section className="category-card border border-[#E3E4E6] rounded-lg bg-white" aria-label={`Ticket category ${cat.name || cat.id}`}>
      <div className="flex items-center justify-between gap-3 p-4">
        <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}
          className="min-w-0 text-left">
          <span className="text-sm font-semibold text-[#333333] break-words">{cat.name || `Tier #${cat.id}`}</span>
          <span className="block text-xs text-[#999999]">
            Base price {formatPrice(cat.price, cat.currency || 'NGN')} • {own.length} window{own.length === 1 ? '' : 's'} {expanded ? '▾' : '▸'}
          </span>
        </button>
        {onAddWindow && (
          <button type="button" onClick={() => onAddWindow(cat)}
            aria-label={`Add window for ${cat.name || 'this category'}`}
            className="shrink-0 text-xs font-medium border border-[#E3E4E6] bg-white px-2 py-1 rounded hover:bg-[#F7F8FA]">
            Add Window
          </button>
        )}
      </div>
      {expanded && (
        <div className="px-4 pb-4 space-y-2">
          {own.length === 0 ? (
            <p className="text-xs text-[#999999]">No pricing windows for this category yet.</p>
          ) : own.map((win) => (
            <PricingWindowCard key={win.id} window={win} tiers={[cat]}
              busy={busyWindowId === win.id}
              onEdit={onEditWindow} onToggleActive={onToggleActive}
              onDelete={onDeleteWindow} onRestore={onRestoreWindow} />
          ))}
        </div>
      )}
    </section>
  );
};
export default CategoryCard;
