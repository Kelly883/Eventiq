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
});
