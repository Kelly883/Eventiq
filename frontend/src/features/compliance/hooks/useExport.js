import { useCallback, useState } from 'react';
import { complianceService } from '../services/complianceService';
import { downloadBlobResponse, datedFilename } from '../../admin/utils/csv';

/** Real audit-log CSV export via the compliance service (server attachment). */
export const useExport = () => {
  const [exporting, setExporting] = useState(false);
  const exportData = useCallback(async (params = {}) => {
    setExporting(true);
    try {
      const response = await complianceService.exportAuditLogs(params);
      const result = await downloadBlobResponse(response, datedFilename('audit-logs'));
      if (!result.ok) throw new Error('Export failed: server did not return a file.');
      return result;
    } finally {
      setExporting(false);
    }
  }, []);
  return { exportData, exporting };
};
