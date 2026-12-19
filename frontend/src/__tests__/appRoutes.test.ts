import { describe, it, expect } from 'vitest';
import appSource from '../App.jsx?raw';

describe('App route guards', () => {
  it('organizer dashboard route has a deniedPage like /organizer/events', () => {
    const line = (appSource as string)
      .split('\n')
      .find((l: string) => l.includes('path="/dashboard/organizer"'));
    expect(line).toBeDefined();
    expect(line).toContain('deniedPage');
    expect(line).toContain('AccessDeniedPage');
  });

  it('admin settings route is a splat so nested template routes match', () => {
    expect(appSource).toContain('<Route path="settings/*" element={<AdminSettingsPage />} />');
    expect(appSource).toContain('path="payouts"');
  });

  it('admin dashboard alias and admin catch-all are inside the guarded admin subtree', () => {
    const src = appSource as string;
    const adminStart = src.indexOf('<Route path="/admin"');
    const alias = src.indexOf('<Route path="dashboard" element={<Navigate to="/admin" replace />} />');
    const catchAll = src.indexOf('<Route path="*" element={<AdminNotFoundPage />} />');
    const globalCatchAll = src.indexOf('<Route path="*" element={<NotFoundPage />} />');
    expect(adminStart).toBeGreaterThan(-1);
    expect(alias).toBeGreaterThan(adminStart);
    expect(catchAll).toBeGreaterThan(alias);
    // Admin catch-all must precede (and nest inside) the global 404 route.
    expect(globalCatchAll).toBeGreaterThan(catchAll);
    expect(src).toContain('requiredRole="admin"');
  });
});
