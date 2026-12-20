import React, { useState } from 'react';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';
import { downloadBlobResponse, datedFilename } from '../../admin/utils/csv';
import { showToastWithAction } from '../../../lib/api';

/** Downloads the real server export (GET .../inventory/export?format=csv|json). */
const InventoryExportButton = ({ eventId, onExportStart, onExportComplete }) => {
  const [exporting, setExporting] = useState(false);
  const [format, setFormat] = useState('csv');
  const handleExport = async () => {
    setExporting(true);
    onExportStart?.(format);
    try {
      const response = await inventoryService.exportInventory(eventId, { format });
      const result = await downloadBlobResponse(response, datedFilename(`inventory-${eventId}`, format));
      // downloadBlobResponse treats JSON as an error envelope; a real
      // JSON export carries `inventory`, an error carries `message`.
      if (!result.ok && format === 'json' && result.json?.inventory) {
        const blob = new Blob([JSON.stringify(result.json, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = datedFilename(`inventory-${eventId}`, 'json');
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
        onExportComplete?.(true);
      } else if (!result.ok) {
        showToastWithAction('Export failed', 'Export failed. Please try again.', 'error', 'Retry',
          () => { void handleExport(); });
        onExportComplete?.(false);
      } else {
        onExportComplete?.(true);
      }
    } catch (err) {
      showToastWithAction('Export failed',
        inventoryErrorMessage(err, 'Export failed. Please try again.'), 'error', 'Retry',
        () => { void handleExport(); });
      onExportComplete?.(false);
    } finally {
      setExporting(false);
    }
  };
  return (
    <span className="inline-flex items-center gap-2">
      <label className="sr-only" htmlFor="inventory-export-format">Export format</label>
      <select id="inventory-export-format" value={format} onChange={(e) => setFormat(e.target.value)}
        disabled={exporting}
        className="rounded-lg border border-slate-200 bg-white px-2 py-2.5 text-sm font-semibold text-slate-700">
        <option value="csv">CSV</option>
        <option value="json">JSON</option>
      </select>
      <button type="button" onClick={handleExport} disabled={exporting} aria-busy={exporting}
        className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50">
        {exporting ? 'Exporting…' : `Export ${format.toUpperCase()}`}
      </button>
    </span>
  );
};

export default InventoryExportButton;
