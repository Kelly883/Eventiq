import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
// @ts-ignore -- JSX modules without declarations
import CheckInNavigation from '../components/CheckInNavigation';
// @ts-ignore -- JSX modules without declarations
import EventContextBanner from '../components/EventContextBanner';
// @ts-ignore -- JSX modules without declarations
import VenueEventCard from '../../venue-staff/components/VenueEventCard';
// @ts-ignore -- JSX modules without declarations
import MyTicketsLayout from '../../tickets/components/MyTicketsLayout';
import AvailabilityIndicator from '../../events-calendar/components/events/AvailabilityIndicator';

const EMOJI = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]|\uFE0F/u;

const scopedSources = (): string[] => {
  const roots = [
    'src/features/check-in',
    'src/features/venue-staff',
    'src/features/organizer-profile',
  ];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== '__tests__') walk(path);
      } else if (/\.(jsx|tsx)$/.test(name)) files.push(path);
    }
  };
  roots.forEach(walk);
  files.push(
    'src/features/tickets/components/MyTicketsLayout.jsx',
    'src/features/tickets/pages/TicketDetailPage.jsx',
  );
  return files;
};

describe('other-pages audit part C', () => {
  it('unknown availability says Check availability, never Tickets available', () => {
    const { rerender } = render(
      // API may omit availability_status entirely
      <AvailabilityIndicator availability={undefined} />,
    );
    expect(screen.getByText('Check availability')).toBeInTheDocument();
    expect(screen.queryByText('Tickets available')).not.toBeInTheDocument();

    rerender(
      // Unrecognised status from the API
      <AvailabilityIndicator availability="pending_review" />,
    );
    expect(screen.getByText('Check availability')).toBeInTheDocument();

    // An explicit available status keeps its honest wording.
    rerender(<AvailabilityIndicator availability="available" />);
    expect(screen.getByText('Tickets available')).toBeInTheDocument();
  });

  it('scoped sources carry no emoji glyphs', () => {
    const offenders = scopedSources().filter((file) =>
      EMOJI.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('check-in tabs and venue card actions are 44px indigo targets', () => {
    render(
      <MemoryRouter>
        <CheckInNavigation eventId={7} />
        <VenueEventCard
          event={{ id: 7, title: 'Gala', status: 'published', access: 'staff' }}
        />
      </MemoryRouter>,
    );
    for (const link of screen.getAllByRole('link')) {
      expect(link.className).toContain('min-h-[44px]');
    }
    const start = screen.getByRole('button', { name: /start check-in/i });
    expect(start.className).toContain('min-h-[44px]');
    expect(start.className).toContain('bg-indigo-600');
    expect(start.className).not.toContain('bg-blue-600');
  });

  it('no-event banner is a labelled status without emoji', () => {
    render(
      <MemoryRouter>
        <EventContextBanner eventId={null} venue={{}} noEventLabel="pick one first." />
      </MemoryRouter>,
    );
    const banner = screen.getByText(/No event selected/);
    expect(banner.textContent).not.toMatch(EMOJI);
    expect(banner.closest('[role="status"]')).not.toBeNull();
  });

  it('ticket detail quick actions are emoji-free 44px links', () => {
    render(
      <MemoryRouter initialEntries={['/my-tickets/t1']}>
        <Routes>
          <Route path="/my-tickets/:ticketId" element={<MyTicketsLayout />}>
            <Route index element={<div>detail</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    for (const name of ['View status', 'Delivery status']) {
      const link = screen.getByRole('link', { name });
      expect(link.className).toContain('min-h-[44px]');
      expect(link.textContent).not.toMatch(EMOJI);
    }
  });

  it('settlement dashboard header uses the named chart icon, not emoji', () => {
    const source = readFileSync(
      'src/features/payouts/pages/AdminSettlementDashboardPage.jsx',
      'utf8',
    );
    expect(source).toContain('icon="chart"');
    expect(source).not.toMatch(EMOJI);
  });
});
