import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const files = [
  'src/features/ticketing/pages/TicketTierManagementPage.jsx',
  'src/features/events/components/OrganizerEventLayout.jsx',
  'src/features/events/pages/EventCreatePage.jsx',
  'src/features/events/pages/EventEditPage.jsx',
  'src/features/events/pages/OrganizerEventOverviewPage.jsx',
  'src/features/pricing/components/PricingWindowCard.jsx',
  'src/features/pricing/components/PricingWindowForm.jsx',
  'src/features/pricing/components/TimelineVisualization.jsx',
  'src/features/pricing/pages/EventPricingConfigPage.jsx',
  'src/features/pricing/pages/PricingPreviewPage.jsx',
  'src/features/ticket-inventory/pages/TicketInventoryDashboardPage.jsx',
];
describe('organizer ticketing indigo family', () => {
  it('no coral primary anywhere in organizer event flow', () => {
    for (const f of files) { expect(src(f), f).not.toMatch(/FF6B6B|D94545/i); expect(src(f), f).toContain('#4f46e5'); }
  });
  it('errors/destructive stay red, not indigo', () => {
    const t = src(files[0]);
    expect(t).toContain('text-[#dc2626]');
    expect(t).toMatch(/removeTier\(idx\)[^>]*text-\[#dc2626\]/);
  });
});
