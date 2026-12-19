import React, { useState } from 'react';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';
import { downloadBlobResponse, datedFilename } from '../../admin/utils/csv';
import { showToast } from '../../../lib/api';

/** Downloads the real server export (GET .../inventory/export?format=csv). */
const InventoryExportButton = ({ eventId }) => {
  const [exporting, setExporting] = useState(false);
  const handleExport = async () => {
    setExporting(true);
    try {
      const response = await inventoryService.exportInventory(eventId, { format: 'csv' });
      const result = await downloadBlobResponse(response, datedFilename(`inventory-${eventId}`));
      if (!result.ok) {
        showToast('Export failed', result.json?.message ?? 'The server did not return a file.', 'error');
      }
    } catch (err) {
      showToast('Export failed', inventoryErrorMessage(err, 'Could not export inventory.'), 'error');
    } finally {
      setExporting(false);
    }
  };
  return (
    <button type="button" onClick={handleExport} disabled={exporting} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white border border-slate-200 text-slate-700 text-sm font-semibold shadow-sm hover:bg-slate-50 disabled:opacity-50">
      {exporting ? 'Exporting…' : 'Export CSV'}
    </button>
  );
};

export default InventoryExportButton;
