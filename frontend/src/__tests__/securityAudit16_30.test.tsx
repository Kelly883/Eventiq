import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * Security audit 2026-12-30 #25 (browse ?page= amplification) and
 * #19 (admin-setup token field).
 */

vi.mock('../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
  clearToasts: vi.fn(),
  refreshCsrf: vi.fn(async () => {}),
}));

const adminSetupMock = vi.hoisted(() => vi.fn(async () => ({ message: 'created' })));
vi.mock('../features/auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: null, loading: false, adminSetup: adminSetupMock }),
}));

import { api } from '../lib/api';
// @ts-expect-error plain JSX page
import EventBrowsePage from '../features/events/pages/EventBrowsePage';
// @ts-expect-error plain JSX page
import AdminRegisterPage from '../features/auth/pages/AdminRegisterPage';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };

function eventCalls() {
  return mockedApi.get.mock.calls
    .filter(([url]) => url === '/events')
    .map(([, config]) => config?.params?.page);
}

describe('security audit #25 EventBrowsePage page clamp', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); });

  it('clamps ?page=100000 to the hard cap, then to meta lastPage', async () => {
    mockedApi.get.mockImplementation((url: string, config?: any) => {
      if (url === '/events') {
        return Promise.resolve({
          data: {
            data: [],
            meta: { current_page: config?.params?.page, last_page: 3, per_page: 12, total: 30 },
          },
        });
      }
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/events?page=100000']}>
        <EventBrowsePage />
      </MemoryRouter>,
    );

    // First fetch is capped at 100 (never 100000); once meta loads
    // the page is clamped to lastPage=3 and refetched there.
    await vi.waitFor(() => expect(eventCalls()).toContain(3));
    expect(Math.max(...eventCalls())).toBeLessThanOrEqual(100);
    expect(eventCalls()).not.toContain(100000);
  });

  it('30s refresh refetches only pages actually loaded', async () => {
    vi.useFakeTimers();
    mockedApi.get.mockImplementation((url: string, config?: any) => {
      if (url === '/events') {
        return Promise.resolve({
          data: {
            data: [],
            meta: { current_page: config?.params?.page, last_page: 5, per_page: 12, total: 55 },
          },
        });
      }
      if (url === '/categories') return Promise.resolve({ data: { data: [] } });
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });

    render(
      <MemoryRouter initialEntries={['/events?page=2']}>
        <EventBrowsePage />
      </MemoryRouter>,
    );
    await act(async () => { await Promise.resolve(); });
    const before = eventCalls().length;
    expect(eventCalls()).toEqual([2]);

    await act(async () => { vi.advanceTimersByTime(30000); await Promise.resolve(); });
    const refreshCalls = eventCalls().slice(before);
    // Only page 2 was loaded, so only page 2 refreshes — not 1..2,
    // and certainly not page-many requests.
    expect(refreshCalls).toEqual([2]);
  });
});

describe('security audit #19 AdminRegisterPage setup token', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

  it('asks for the setup token and passes it to adminSetup', async () => {
    mockedApi.get.mockResolvedValue({ data: { required: true } });
    render(
      <MemoryRouter initialEntries={['/admin/register']}>
        <AdminRegisterPage />
      </MemoryRouter>,
    );

    const tokenInput = await screen.findByLabelText(/Setup Token/);
    fireEvent.change(screen.getByLabelText(/Full Name/), { target: { value: 'Root Admin' } });
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'root@example.test' } });
    fireEvent.change(screen.getByLabelText(/^Password$/), { target: { value: 'SecurePass123!' } });
    fireEvent.change(screen.getByLabelText(/Confirm Password/), { target: { value: 'SecurePass123!' } });
    fireEvent.change(tokenInput, { target: { value: 'operator-token' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Administrator Account/ }));

    await vi.waitFor(() => expect(adminSetupMock).toHaveBeenCalled());
    expect(adminSetupMock).toHaveBeenCalledWith(
      'Root Admin', 'root@example.test', 'SecurePass123!', 'SecurePass123!', 'operator-token',
    );
  });
});
