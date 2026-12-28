import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Other-pages audit part B: organizer event layout/list/overview,
 * create/edit forms and banner upload.
 * Coral -> indigo, emoji icons -> inline SVG, 44px touch targets,
 * 16px mobile inputs (no iOS zoom), labelled fields, empty vs error
 * kept distinct, EventIQ casing.
 */
const FILES = {
  layout: 'src/features/events/components/OrganizerEventLayout.jsx',
  banner: 'src/features/events/components/BannerUpload.jsx',
  create: 'src/features/events/pages/EventCreatePage.jsx',
  edit: 'src/features/events/pages/EventEditPage.jsx',
  list: 'src/features/events/pages/OrganizerEventListPage.jsx',
  overview: 'src/features/events/pages/OrganizerEventOverviewPage.jsx',
} as const;

const src = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const all = Object.values(FILES).map(src);

describe('other-pages audit B (organizer events)', () => {
  it('no coral brand colour remains; indigo is the action colour', () => {
    for (const code of all) {
      expect(code).not.toMatch(/#FF6B6B|#D94545|#FF9E9E/i);
      expect(code).not.toMatch(/Eventiq/); // brand casing is EventIQ
    }
    for (const key of ['layout', 'create', 'edit', 'list', 'overview'] as const) {
      expect(src(FILES[key])).toContain('#4f46e5');
      expect(src(FILES[key])).toContain('#4338ca');
    }
  });

  it('field errors stay red, distinct from indigo actions', () => {
    for (const key of ['create', 'edit'] as const) {
      expect(src(FILES[key])).toContain('text-[#dc2626]');
      expect(src(FILES[key])).toContain("border-[#dc2626]");
    }
  });

  it('no emoji icons; inline SVG icons instead', () => {
    for (const code of all) {
      expect(code).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]|\uFE0F/u);
      expect(code).toContain('<svg');
    }
  });

  it('interactive targets are at least 44px and inputs are 16px on mobile', () => {
    for (const code of all) {
      expect(code).toContain('min-h-[44px]');
    }
    for (const key of ['create', 'edit', 'list'] as const) {
      expect(src(FILES[key])).toContain('text-base sm:text-sm');
      // no bare text-sm form controls left (iOS zoom + small targets)
      expect(src(FILES[key])).not.toMatch(/py-2(?:\.5)? px-3 text-sm/);
    }
  });

  it('form fields are programmatically labelled with described errors', () => {
    for (const key of ['create', 'edit'] as const) {
      const code = src(FILES[key]);
      expect(code).toContain('htmlFor="event-title"');
      expect(code).toContain('id="event-title"');
      expect(code).toContain('aria-describedby');
      expect(code).toContain('aria-invalid');
    }
    expect(src(FILES.banner)).toContain('aria-invalid');
    expect(src(FILES.list)).toContain('aria-label="Search events by title"');
  });

  it('navigation state is exposed to assistive tech', () => {
    expect(src(FILES.layout)).toContain('aria-current');
    expect(src(FILES.list)).toContain('aria-pressed');
  });

  it('empty and error states stay distinct on the list page', () => {
    const code = src(FILES.list);
    expect(code).toContain('role="alert"');
    expect(code).toContain('No upcoming events');
    expect(code).toContain('No events match');
    expect(code).toContain('Access Denied');
  });
});
