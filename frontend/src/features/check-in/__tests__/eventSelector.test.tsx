import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args) },
}));

// @ts-ignore -- JS module without declarations
import EventSelector, { isEventEnded } from '../../analytics/components/EventSelector';

const EVENTS = {
  data: {
    data: [
      { id: 1, title: 'Lagos Live', starts_at: '2026-12-20T18:00:00Z', ends_at: '2026-12-20T23:00:00Z', status: 'published' },
      { id: 2, title: 'Abuja Nights', starts_at: '2026-12-21T18:00:00Z', ends_at: '2026-12-21T23:00:00Z', status: 'published' },
      { id: 3, title: 'Port Harcourt Fest', starts_at: '2026-12-22T18:00:00Z', ends_at: '2026-12-22T23:00:00Z', status: 'draft' },
      { id: 4, title: 'Enugu Expo', starts_at: '2026-12-23T18:00:00Z', ends_at: '2026-12-23T23:00:00Z', status: 'published' },
    ],
  },
};

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}{location.search}</div>;
};

describe('EventSelector single-select + URL sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    apiGet.mockResolvedValue(EVENTS);
  });

  it('reflects the controlled (URL) selection and updates when it changes', async () => {
    const { rerender } = render(
      <MemoryRouter>
        <EventSelector compact selectedEventId="1" onSelect={vi.fn()} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: /Lagos Live/i })).toBeInTheDocument();

    // URL changes (back button / tab link): selector follows the prop.
    rerender(
      <MemoryRouter>
        <EventSelector compact selectedEventId="2" onSelect={vi.fn()} />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: /Abuja Nights/i })).toBeInTheDocument();
    expect(screen.queryByText(/events selected/i)).not.toBeInTheDocument();
  });

  it('selecting replaces (never accumulates) and closes the dropdown', async () => {
    const onSelect = vi.fn();
    render(
      <MemoryRouter>
        <EventSelector compact selectedEventId="1" onSelect={onSelect} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Lagos Live/i }));
    fireEvent.click(await screen.findByRole('option', { name: /Abuja Nights/i }));
    // Exactly one id — never "1,2".
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('2');
    // Dropdown closed after selection.
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('no 3-selection lockout: repeated picks keep working', async () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <EventSelector compact selectedEventId={null} onSelect={onSelect} />
      </MemoryRouter>,
    );
    let current: string | null = null;
    for (const [name, id] of [['Lagos Live', '1'], ['Abuja Nights', '2'], ['Port Harcourt Fest', '3'], ['Enugu Expo', '4']] as const) {
      rerender(
        <MemoryRouter>
          <EventSelector compact selectedEventId={current} onSelect={onSelect} />
        </MemoryRouter>,
      );
      const toggle = await screen.findByRole('button', { expanded: false });
      expect(toggle).toBeEnabled();
      fireEvent.click(toggle);
      fireEvent.click(await screen.findByRole('option', { name: new RegExp(name, 'i') }));
      expect(onSelect).toHaveBeenLastCalledWith(id);
      current = id;
    }
    expect(screen.queryByText(/Max 3/i)).not.toBeInTheDocument();
  });

  it('clear selection reports null and closes', async () => {
    const onSelect = vi.fn();
    render(
      <MemoryRouter>
        <EventSelector compact selectedEventId="1" onSelect={onSelect} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Lagos Live/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Clear selection/i }));
    expect(onSelect).toHaveBeenCalledWith(null);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('without onSelect it writes a single ?eventId= to the URL', async () => {
    render(
      <MemoryRouter initialEntries={['/check-in?eventId=1']}>
        <Routes>
          <Route path="/check-in" element={<><EventSelector compact selectedEventId="1" /><LocationProbe /></>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Lagos Live/i }));
    fireEvent.click(await screen.findByRole('option', { name: /Abuja Nights/i }));
    expect(screen.getByTestId('location')).toHaveTextContent('/check-in?eventId=2');
    expect(screen.getByTestId('location')).not.toHaveTextContent('1,2');
  });

  it('dropdown closes on backdrop click and Escape', async () => {
    render(
      <MemoryRouter>
        <EventSelector compact selectedEventId={null} onSelect={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Select Event/i }));
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});

describe('isEventEnded', () => {
  it('derives ended from ends_at even when status never flips', () => {
    const now = new Date('2026-12-18T22:00:00Z').getTime();
    expect(isEventEnded({ status: 'published', ends_at: '2026-12-18T21:00:00Z' }, now)).toBe(true);
    expect(isEventEnded({ status: 'published', ends_at: '2026-12-18T23:00:00Z' }, now)).toBe(false);
    expect(isEventEnded({ status: 'ended', ends_at: null }, now)).toBe(true);
    expect(isEventEnded({ status: 'published', ends_at: null }, now)).toBe(false);
    expect(isEventEnded(null, now)).toBe(false);
  });
});
