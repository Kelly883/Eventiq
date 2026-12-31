import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  getTicketTiers: vi.fn(), updateTicketTiers: vi.fn(),
  showToast: vi.fn(), showToastWithAction: vi.fn(),
}));
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), put: vi.fn() },
  showToast: mocks.showToast,
  showToastWithAction: mocks.showToastWithAction,
}));
vi.mock('../../services/ticketingService', () => ({
  ticketingService: {
    getTicketTiers: mocks.getTicketTiers,
    updateTicketTiers: mocks.updateTicketTiers,
  },
}));
vi.mock('../../hooks/useUnsavedChangesBlocker', () => ({
  useUnsavedChangesBlocker: () => ({ state: 'unblocked' }),
}));
// Audit #92: preserved drafts are bound to the signed-in account.
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'organizer-1' } }),
}));

// @ts-ignore JSX page
import TicketTierManagementPage from '../TicketTierManagementPage';

const EVENT = { id: 5, title: 'Jazz Night', status: 'draft', venue_name: 'Arena' };
const TIER = { id: 11, name: 'Regular', description: 'GA', price: 1000, quantity: 50, sold_count: 0 };
const err = (status: number, data: any = {}) => ({ response: { status, data } });

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/organizer/events/5/ticketing']}>
      <Routes>
        <Route path="/organizer/events/:eventId/ticketing" element={<TicketTierManagementPage />} />
        <Route path="/organizer/events" element={<div>Event list page</div>} />
        <Route path="/login" element={<div>Login page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}
async function renderAndEdit() {
  renderPage();
  const name = await screen.findByDisplayValue('Regular');
  fireEvent.change(name, { target: { value: 'Regular Plus' } });
  return name as HTMLInputElement;
}

describe('PRD 307 ticket tier error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    mocks.getTicketTiers.mockResolvedValue({ event: EVENT, tiers: [TIER] });
    mocks.updateTicketTiers.mockResolvedValue({});
  });

  it('load failure shows friendly message with Retry and recovers; 401 goes to login', async () => {
    mocks.getTicketTiers
      .mockRejectedValueOnce(err(500, { message: 'SQLSTATE boom' }))
      .mockResolvedValue({ event: EVENT, tiers: [TIER] });
    const { unmount } = renderPage();
    expect(await screen.findByText(/something went wrong|failed to load/i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByDisplayValue('Regular')).toBeInTheDocument();
    unmount();

    mocks.getTicketTiers.mockRejectedValue(err(401));
    renderPage();
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('validation highlights the problematic tier and each invalid field', async () => {
    renderPage();
    const price = await screen.findByDisplayValue('1000');
    fireEvent.change(price, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText(/price must be greater than 0 \(free tiers/i)).toBeInTheDocument();
    expect(price.closest('[data-tier-index]')).toHaveAttribute('data-has-errors', 'true');
    expect(mocks.updateTicketTiers).not.toHaveBeenCalled();
  });

  it('network save failure: connection message with Retry action, form stays editable with data', async () => {
    mocks.updateTicketTiers
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({});
    const name = await renderAndEdit();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(mocks.showToastWithAction).toHaveBeenCalledWith(
      expect.stringMatching(/failed to save tiers/i),
      expect.stringMatching(/check your connection and try again/i),
      'error', 'Retry', expect.any(Function)));
    expect(name.value).toBe('Regular Plus');
    expect(name).not.toBeDisabled();
    const retry = mocks.showToastWithAction.mock.calls[mocks.showToastWithAction.mock.calls.length - 1][4];
    retry();
    await waitFor(() => expect(mocks.updateTicketTiers).toHaveBeenCalledTimes(2));
  });

  it.each([
    [400, /invalid tier data/i],
    [403, /don't have permission to edit this event/i],
    [500, /server error\. please try again later/i],
  ])('save %s maps to a friendly message, no raw server text', async (status, pattern) => {
    mocks.updateTicketTiers.mockRejectedValue(err(status, { message: 'SQLSTATE[HY000] raw' }));
    await renderAndEdit();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => {
      const calls = [...mocks.showToast.mock.calls, ...mocks.showToastWithAction.mock.calls];
      expect(calls.some((c) => pattern.test(String(c[1])))).toBe(true);
      expect(calls.some((c) => /SQLSTATE/.test(String(c[1])))).toBe(false);
    });
  });

  it('form is disabled with a spinner while saving', async () => {
    let resolveSave: (v: any) => void = () => {};
    mocks.updateTicketTiers.mockReturnValue(new Promise((res) => { resolveSave = res; }));
    const name = await renderAndEdit();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByRole('button', { name: /saving/i })).toBeDisabled();
    expect(name).toBeDisabled();
    resolveSave({});
    await waitFor(() => expect(screen.getByDisplayValue('Regular')).not.toBeDisabled());
  });

  it('event deleted mid-edit (404 on save) says Event no longer exists and goes to the event list', async () => {
    mocks.updateTicketTiers.mockRejectedValue(err(404, { message: 'Not found' }));
    await renderAndEdit();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText('Event list page')).toBeInTheDocument();
    const calls = [...mocks.showToast.mock.calls, ...mocks.showToastWithAction.mock.calls];
    expect(calls.some((c) => /event no longer exists/i.test(`${c[0]} ${c[1]}`))).toBe(true);
  });

  it('conflict (409, tier changed/deleted on backend) reloads tiers with a message', async () => {
    mocks.updateTicketTiers.mockRejectedValue(err(409, { message: 'conflict' }));
    mocks.getTicketTiers
      .mockResolvedValueOnce({ event: EVENT, tiers: [TIER] })
      .mockResolvedValue({ event: EVENT, tiers: [{ ...TIER, name: 'Regular (updated)' }] });
    await renderAndEdit();
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByDisplayValue('Regular (updated)')).toBeInTheDocument();
    const calls = [...mocks.showToast.mock.calls, ...mocks.showToastWithAction.mock.calls];
    expect(calls.some((c) => /changed|deleted|reloaded/i.test(`${c[0]} ${c[1]}`))).toBe(true);
  });

  it('session expiry mid-save (401) redirects to login and preserves the form for retry', async () => {
    mocks.updateTicketTiers.mockRejectedValue(err(401));
    const { unmount } = renderPage();
    const name = await screen.findByDisplayValue('Regular');
    fireEvent.change(name, { target: { value: 'Regular Plus' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    unmount();

    // Back from login: the preserved edits are restored, still unsaved.
    mocks.getTicketTiers.mockResolvedValue({ event: EVENT, tiers: [TIER] });
    renderPage();
    expect(await screen.findByDisplayValue('Regular Plus')).toBeInTheDocument();
    expect(screen.getByText(/unsaved changes/i)).toBeInTheDocument();
  });
});
