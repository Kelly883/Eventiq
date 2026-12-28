import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), delete: vi.fn(), showToast: vi.fn(), showToastWithAction: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, post: vi.fn(), patch: vi.fn(), delete: mocks.delete },
  showToast: mocks.showToast,
  showToastWithAction: mocks.showToastWithAction,
}));

// @ts-ignore JSX component
import OrganizerEventListPage from '../pages/OrganizerEventListPage';

const page = (title: string) => ({
  data: {
    data: [{ id: 1, title, status: 'published', start_datetime: '2027-01-01T19:00:00Z', tickets_sold: 0, capacity: 10 }],
    meta: { current_page: 1, last_page: 1, total: 1, per_page: 15 },
  },
});

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><OrganizerEventListPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('PRD 299 event list error handling', () => {
  beforeEach(() => vi.clearAllMocks());

  it('initial network failure shows full error banner with Retry', async () => {
    mocks.get.mockRejectedValue(new Error('Network Error'));
    renderList();
    expect(await screen.findByText(/Failed to load your events\. Please try again\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^retry$/i })).toBeTruthy();
  });

  it('403 shows Access Denied with a link home', async () => {
    mocks.get.mockRejectedValue({ response: { status: 403, data: { message: 'Forbidden' } } });
    renderList();
    expect(await screen.findByText(/Access Denied — only organizers/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /go home/i })).toBeTruthy();
  });

  it('tab failure keeps loaded events, toasts, and reverts the tab', async () => {
    mocks.get.mockImplementation((_url: string, opts?: { params?: { status?: string } }) => {
      if (opts?.params?.status === 'past') return Promise.reject(new Error('Network Error'));
      return Promise.resolve(page('Lagos Jazz Night'));
    });
    renderList();
    expect(await screen.findByText('Lagos Jazz Night')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^past$/i }));
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      'Could not load events', expect.any(String), 'error'));
    expect(screen.getByText('Lagos Jazz Night')).toBeTruthy();
    // Upcoming tab is active again after the revert.
    await waitFor(() => expect(screen.getByRole('button', { name: /^upcoming$/i }).className).toContain('bg-[#4f46e5]'));
    expect(screen.getByRole('button', { name: /^upcoming$/i }).className).not.toContain('bg-[#FF6B6B]');
  });

  it('delete failure toasts exact message with Retry action', async () => {
    mocks.get.mockResolvedValue(page('Lagos Jazz Night'));
    mocks.delete.mockRejectedValue(new Error('Network Error'));
    renderList();
    expect(await screen.findByText('Lagos Jazz Night')).toBeTruthy();
    // Step 193: confirmation modal instead of window.confirm.
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    const deleteButtons = screen.getAllByRole('button', { name: /^delete$/i });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    await waitFor(() => expect(mocks.showToastWithAction).toHaveBeenCalledWith(
      'Delete failed', 'Failed to delete event. Please try again.', 'error', 'Retry', expect.any(Function)));
  });
});
