import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
import { showToast } from '../../../../lib/api';
// @ts-expect-error plain JSX page
import EventEditPage from '../EventEditPage';

const EVENT = {
  id: 5, title: 'Jazz Night', description: 'Live', category: 'concert',
  status: 'draft', raw_status: 'draft',
  start_datetime: '2027-01-10T18:00:00.000Z', end_datetime: '2027-01-10T22:00:00.000Z',
  venue_name: 'Hall', venue_address: '1 St', capacity: 100, is_public: true,
  ticket_tiers: [{ id: 11, name: 'Regular', price: 1000, quantity: 50, sold_count: 0 }],
};

describe('PRD 272 EventEditPage banner client validation', () => {
  beforeEach(() => vi.clearAllMocks());
  it('rejects a non-image banner file before upload', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/organizer/events/5/edit']}>
        <Routes>
          <Route path="/organizer/events/:eventId" element={<Outlet context={{ event: EVENT }} />}>
            <Route path="edit" element={<EventEditPage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByLabelText('Status');
    const input = container.querySelector('input[type="file"]')!;
    const bad = new File(['MZ'], 'evil.exe', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [bad] } });
    expect(showToast).toHaveBeenCalledWith('Invalid file type', expect.any(String), 'error');
    expect(screen.queryByText(/New file selected/)).toBeNull();
  });
});
