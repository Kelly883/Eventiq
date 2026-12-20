import { describe, expect, it } from 'vitest';
import {
  AUDIT_LOG_ACTIONS,
  AUDIT_LOG_STATUSES,
  AUDIT_LOG_TARGET_TYPES,
  COMPLIANCE_CLASSIFICATIONS,
  isAuditLogStatus,
  normalizeAuditLog,
} from '../audit';
import { REPORT_FORMATS, REPORT_STATUSES, REPORT_TYPES } from '../report';

// Step 104: audit/report TS types + runtime enum constants.
describe('compliance types (step 104)', () => {
  it('exports runtime constants for every enum', () => {
    expect(AUDIT_LOG_ACTIONS.length).toBeGreaterThan(0);
    expect(AUDIT_LOG_TARGET_TYPES).toContain('user');
    expect(AUDIT_LOG_STATUSES).toContain('success');
    expect(COMPLIANCE_CLASSIFICATIONS).toEqual(['public', 'internal', 'confidential', 'restricted']);
    expect(REPORT_TYPES).toEqual([
      'data_access', 'user_activity', 'payment_audit', 'refund_audit', 'data_retention', 'incident_report',
    ]);
    expect(REPORT_FORMATS).toEqual(['pdf', 'csv', 'json']);
    expect(REPORT_STATUSES).toEqual(['queued', 'generating', 'completed', 'failed']);
  });

  it('normalizeAuditLog preserves unknown enum values verbatim', () => {
    const log = normalizeAuditLog({ id: '1', action: 'legacy_unknown_action', status: 'weird' });
    expect(log.action).toBe('legacy_unknown_action');
    expect(log.status).toBe('weird');
    expect(log.metadata).toEqual({});
    expect(isAuditLogStatus('success')).toBe(true);
    expect(isAuditLogStatus('weird')).toBe(false);
  });
});
