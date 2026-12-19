import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const apiGet = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: { get: (...args: unknown[]) => apiGet(...args) },
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { name: 'Door Dana' }, logout: vi.fn() }),
}));

// @ts-ignore -- JS module without declarations
import CheckInExportPage from '../pages/CheckInExportPage';

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/check-in/export" element={<CheckInExportPage />} />
      </Routes>
    </MemoryRouter>,
  );

describe('CheckInExportPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => 'blob:export');
    URL.revokeObjectURL = vi.fn();
  });

  it('no-event export requires explicit confirmation (no one-click dump)', async () => {
    apiGet.mockImplementation((url: string) =>
      url === '/venue/events'
        ? Promise.resolve({ data: { data: [] } })
        : Promise.resolve({ data: 'csv-data' }));
    renderAt('/check-in/export');

    fireEvent.click(await screen.findByRole('button', { name: /Export as CSV/i }));
    // Confirmation shown; nothing exported yet.
    expect(await screen.findByText(/Export check-ins for ALL your events/i)).toBeInTheDocument();
    expect(apiGet).not.toHaveBeenCalledWith('/venue/check-ins/export', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));
    expect(screen.queryByText(/Export check-ins for ALL/i)).not.toBeInTheDocument();
    expect(apiGet).not.toHaveBeenCalledWith('/venue/check-ins/export', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: /Export as CSV/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Yes, export all events/i }));
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith('/venue/check-ins/export', {
        params: { event_id: null, format: 'csv' },
        responseType: 'blob',
      }));
  });

  it('invalid event id shows not-found state and disables export', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url === '/venue/events') return Promise.resolve({ data: { data: [] } });
      return Promise.reject({ response: { status: 404, data: {} } });
    });
    renderAt('/check-in/export?eventId=999');
    expect(await screen.findByRole('alert')).toHaveTextContent('Event not found');
    expect(screen.getByRole('button', { name: /Export as CSV/i })).toBeDisabled();
    expect(screen.queryByText(/Event #999/)).not.toBeInTheDocument();
  });

  it('banner shows the event name, not Event #id', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url === '/venue/events') {
        return Promise.resolve({
          data: { data: [{ id: 7, title: 'Lagos Live', starts_at: '2026-12-20T18:00:00Z', status: 'published' }] },
        });
      }
      if (url === '/venue/events/7') {
        return Promise.resolve({ data: { data: { id: 7, title: 'Lagos Live', status: 'published' } } });
      }
      return Promise.resolve({ data: 'csv-data' });
    });
    renderAt('/check-in/export?eventId=7');
    expect(await screen.findByText(/Exporting data for:/)).toBeInTheDocument();
    expect(await screen.findAllByText('Lagos Live')).not.toHaveLength(0);
    expect(screen.queryByText(/Event #7/)).not.toBeInTheDocument();
    // Desk header present: home + sign out (no dead end).
    expect(screen.getByRole('link', { name: 'Home' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign out/i })).toBeInTheDocument();
  });
});
