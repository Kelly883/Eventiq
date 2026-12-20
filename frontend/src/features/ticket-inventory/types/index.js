// Type definitions for the ticket-inventory feature (JSDoc typedefs).
//
// Shapes mirror the real backend contracts in
// backend/app/Features/Inventory/Controllers/InventoryController.php and
// services/inventoryService.js — not the snake_case Eloquent resource shape.
// This replaces the orphaned src/features/ticketInventory/types/inventory.js,
// whose `export { TicketInventory, ... }` re-exported typedef names as values
// (a runtime ReferenceError if ever imported) and which nothing referenced.

/**
 * Adjustment kinds recorded in inventory_adjustments.adjustment_type.
 * @typedef {'manual_increase' | 'manual_decrease' | 'reallocation' | 'system_correction'} AdjustmentType
 */

/**
 * One tier row from GET /organizer/events/{eventId}/inventory/summary.
 * @typedef {Object} InventorySummaryTier
 * @property {string} tierId
 * @property {string} tierName
 * @property {number} allocated
 * @property {number} sold
 * @property {number} available
 * @property {boolean} isLowStock
 */

/**
 * GET /organizer/events/{eventId}/inventory/summary response.
 * @typedef {Object} InventorySummary
 * @property {number} totalCapacity
 * @property {number} totalSold
 * @property {number} totalAvailable
 * @property {number} utilizationPercentage
 * @property {number} lowStockTierCount
 * @property {InventorySummaryTier[]} tiers
 */

/**
 * Pricing window nested in a detailed-inventory tier.
 * quantityLimit/quantityAvailable are null for unlimited windows.
 * @typedef {Object} InventoryPricingWindow
 * @property {string} windowId
 * @property {string} windowName
 * @property {string|null} startDateTime
 * @property {string|null} endDateTime
 * @property {number|null} quantityLimit
 * @property {number} quantitySold
 * @property {number|null} quantityAvailable
 * @property {boolean} isActive
 * @property {number} priority
 */

/**
 * One tier row from GET /organizer/events/{eventId}/inventory.
 * @typedef {Object} InventoryTier
 * @property {string} tierId
 * @property {string} tierName
 * @property {number|null} basePrice
 * @property {number} totalAllocated
 * @property {number} totalSold
 * @property {number} totalAvailable
 * @property {number} utilizationPercentage
 * @property {boolean} isLowStock
 * @property {number|null} lowStockThreshold
 * @property {InventoryPricingWindow[]} pricingWindows
 */

/**
 * PATCH /organizer/events/{eventId}/inventory/adjust request body.
 * tierIdOrWindowId is a bigint tier id or a pricing-window UUID, as a string.
 * @typedef {Object} AdjustInventoryPayload
 * @property {string} tierIdOrWindowId
 * @property {number} newQuantity Integer >= 0, not below sold, within event capacity.
 * @property {string} [reason] Max 500 chars.
 */

/**
 * PATCH .../inventory/adjust success response.
 * @typedef {Object} AdjustInventoryResult
 * @property {string} tierId Tier id, or pricing-window id when a window was adjusted.
 * @property {string} tierName
 * @property {number} newQuantity
 * @property {number} previousQuantity
 * @property {number} quantityDelta
 * @property {string} message
 */

/**
 * One row from GET /organizer/events/{eventId}/inventory/audit-log.
 * @typedef {Object} InventoryAdjustment
 * @property {string} id
 * @property {string} tierId
 * @property {string} tierName
 * @property {string} organizerId
 * @property {string} organizerName
 * @property {AdjustmentType} adjustmentType
 * @property {number} quantityBefore
 * @property {number} quantityAfter
 * @property {number} quantityDelta
 * @property {string|null} reason
 * @property {string|null} createdAt ISO 8601.
 */

/**
 * GET .../inventory/audit-log response (paginated, most recent first).
 * @typedef {Object} InventoryAuditLog
 * @property {InventoryAdjustment[]} adjustments
 * @property {number} total
 * @property {number} page
 * @property {number} limit
 */

export {};
