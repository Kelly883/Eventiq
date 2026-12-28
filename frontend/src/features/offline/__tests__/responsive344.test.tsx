import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const state = vi.hoisted(() => ({ current: {} as any }));
vi.mock('../hooks/useOfflineSync', async (importOriginal) => {
  const actual = await importOriginal<any>();
  return { ...actual, useOfflineSync: () => state.current };
});
vi.mock('../services/deviceToken', () => ({
  getDeviceSecret: () => 'secret',
  getDeviceToken: () => 'tok',
  storeDeviceSecret: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ api: { patch: vi.fn() }, showToast: vi.fn() }));

// @ts-ignore JSX pages
import OfflineTicketsPage from '../pages/OfflineTicketsPage';
// @ts-ignore JSX pages
import OfflineSyncSettingsPage from '../pages/OfflineSyncSettingsPage';
import { OfflineTicketCard } from '../components/OfflineTicketCard';

/**
 * PRD 344 responsive tests at 375 / 768 / 1024.
 *
 * Honest limits: jsdom does no layout, so scrollWidth/overflow cannot
 * be measured here. These tests pin the responsive contract that
 * prevents horizontal scrolling in a real browser — fluid containers
 * (w-full + max-w-*), breakpoint classes (sm:/md:), wrapping flex,
 * min-w-0/break-all on long values, and no fixed pixel width wider
 * than the viewport — with matchMedia/innerWidth set per width.
 * Real-device/browser overflow remains unverified by this suite.
 */
const WIDTHS = [375, 768, 1024];

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: width });
  window.matchMedia = ((query: string) => {
    const min = /\(min-width:\s*(\d+)px\)/.exec(query);
    const max = /\(max-width:\s*(\d+)px\)/.exec(query);
    const matches = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
    return {
      matches, media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    };
  }) as never;
  // Tailwind breakpoints: sm=640, md=768, lg=1024.
  expect(window.matchMedia('(min-width: 640px)').matches).toBe(width >= 640);
  expect(window.matchMedia('(min-width: 768px)').matches).toBe(width >= 768);
  expect(window.matchMedia('(min-width: 1024px)').matches).toBe(width >= 1024);
}

/** No element may carry a fixed pixel width/min-width wider than the viewport. */
function expectNoFixedOverflow(container: HTMLElement, width: number) {
  container.querySelectorAll('*').forEach((el) => {
    const cls = typeof el.className === 'string' ? el.className : '';
    for (const m of cls.matchAll(/(?:^|\s)(?:min-)?w-\[(\d+)px\]/g)) {
      expect(Number(m[1]), `${cls} at ${width}px`).toBeLessThanOrEqual(width);
    }
    const styleWidth = (el as HTMLElement).style?.width;
    if (styleWidth?.endsWith('px')) {
      expect(Number.parseInt(styleWidth, 10)).toBeLessThanOrEqual(width);
    }
  });
}

const longTicket = {
  id: 't1', eventId: 'e1', ticketTierId: 'tier1', status: 'valid',
  ticket_code: 'TCK-VERYLONGTICKETCODEWITHOUTSPACES1234567890ABCDEFGHIJ',
  qrCodeData: 'TCK-VERYLONGTICKETCODEWITHOUTSPACES1234567890ABCDEFGHIJ',
  orderNumber: 'ORD-1234567890-ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  attendeeName: 'Ada Lovelace', checkedInAt: null, updatedAt: null,
};
const event = {
  id: 'e1', name: 'A Very Long Event Name That Must Truncate On Mobile Screens',
  startDate: '2026-12-25T19:00:00', venueName: 'Eko Convention Centre, Victoria Island, Lagos',
};

describe('PRD 344 offline responsive layout (375/768/1024)', () => {
  const originalMatchMedia = window.matchMedia;
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    state.current = {
      tickets: [longTicket], events: [event],
      tiers: [{ id: 'tier1', eventId: 'e1', name: 'VIP', price: '100', currency: 'NGN', updatedAt: null }],
      lastSyncedAt: new Date().toISOString(), isStale: false, cacheError: null,
      isSyncing: false, syncError: null, syncRetryAttempt: 0,
      sync: vi.fn().mockResolvedValue(true), clearCached: vi.fn(), clearSyncError: vi.fn(),
    };
  });
  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  it.each(WIDTHS)('OfflineTicketsPage adapts at %ipx without fixed overflow', (width) => {
    setViewport(width);
    const { container } = render(
      <div style={{ width }}><MemoryRouter><OfflineTicketsPage /></MemoryRouter></div>,
    );
    expect(screen.getByRole('heading', { name: 'Offline tickets' })).toBeInTheDocument();
    const root = container.querySelector('div.mx-auto');
    expect(root?.className).toContain('w-full');
    expect(root?.className).toContain('max-w-4xl');
    expect(root?.className).toContain('p-4');
    expect(root?.className).toContain('sm:p-6');
    // Ticket grid: 1 column on mobile, 2 from md (768) up.
    const grid = container.querySelector('div.grid');
    expect(grid?.className).toContain('md:grid-cols-2');
    expectNoFixedOverflow(container, width);
  });

  it.each(WIDTHS)('OfflineSyncSettingsPage adapts at %ipx without fixed overflow', (width) => {
    setViewport(width);
    const { container } = render(
      <div style={{ width }}><MemoryRouter><OfflineSyncSettingsPage /></MemoryRouter></div>,
    );
    expect(screen.getByRole('heading', { name: 'Offline Tickets & Devices' })).toBeInTheDocument();
    const root = container.querySelector('div.mx-auto');
    expect(root?.className).toContain('w-full');
    expect(root?.className).toContain('max-w-3xl');
    expect(screen.getByRole('button', { name: 'Sync Now' })).toBeInTheDocument();
    expectNoFixedOverflow(container, width);
  });

  it.each(WIDTHS)('OfflineTicketCard stacks/wraps long values at %ipx', (width) => {
    setViewport(width);
    const { container } = render(
      <div style={{ width }}>
        <OfflineTicketCard ticket={longTicket as never} event={event as never} tier={null} />
      </div>,
    );
    const card = container.querySelector('article');
    // Column on mobile, row from md; fluid width with min-w-0.
    expect(card?.className).toContain('flex-col');
    expect(card?.className).toContain('md:flex-row');
    expect(card?.className).toContain('w-full');
    expect(card?.className).toContain('min-w-0');
    // Long ticket code wraps instead of forcing horizontal scroll.
    const code = screen.getByText(longTicket.ticket_code);
    expect(code.className).toContain('break-all');
    expect(code.className).toContain('min-w-0');
    // QR shrinks on mobile.
    const qr = container.querySelector('svg');
    expect(qr?.getAttribute('class')).toContain('h-28');
    expect(qr?.getAttribute('class')).toContain('md:h-40');
    expectNoFixedOverflow(container, width);
  });
});
