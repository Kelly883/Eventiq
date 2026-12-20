import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, createMemoryRouter, RouterProvider } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(),
  showToast: vi.fn(), showToastWithAction: vi.fn(),
  toastError: vi.fn(), toastSuccess: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get, post: mocks.post, put: mocks.put, patch: mocks.patch, delete: mocks.delete },
  showToast: mocks.showToast,
  showToastWithAction: mocks.showToastWithAction,
}));
vi.mock('../../../lib/toast', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, info: vi.fn() },
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u-1' }, organizerId: 7 }),
}));

// @ts-ignore JSX pages
import OrganizerPublicProfilePage from '../pages/OrganizerPublicProfilePage';
// @ts-ignore JSX pages
import OrganizerProfileEditPage from '../pages/OrganizerProfileEditPage';
// @ts-ignore JSX pages
import OrganizerProfileSettingsPage from '../pages/OrganizerProfileSettingsPage';

const PROFILE = { id: 7, displayName: 'Lagos Live', bio: 'Gigs', isPublic: true, totalEventsCreated: 1, totalTicketsSold: 2 };
const SETTINGS = {
  organizerId: 7, isPublic: true, emailPublic: false, phonePublic: false,
  hideSocialLinks: false, hideBrandingColors: false,
  notificationPreferences: { ticketSales: true },
};
const err = (status: number, data: any = {}) => ({ response: { status, data } });

// Edit page uses useBlocker, so it needs a data router.
function renderEdit() {
  class TestRequest {
    url: string; signal?: AbortSignal; method: string;
    constructor(input: string | URL, init: { signal?: AbortSignal; method?: string } = {}) {
      this.url = String(input); this.signal = init.signal ?? undefined; this.method = init.method ?? 'GET';
    }
  }
  globalThis.Request = TestRequest as unknown as typeof Request;
  const router = createMemoryRouter(
    [{
      path: '*',
      element: (
        <Routes>
          <Route path="/organizer/profile/edit" element={<OrganizerProfileEditPage />} />
          <Route path="/login" element={<div>Login page</div>} />
          <Route path="/o/:organizerId" element={<div>Public profile page</div>} />
        </Routes>
      ),
    }],
    { initialEntries: ['/organizer/profile/edit'] },
  );
  return render(<RouterProvider router={router} />);
}
const renderPublic = () => render(
  <MemoryRouter initialEntries={['/o/7']}>
    <Routes><Route path="/o/:organizerId" element={<OrganizerPublicProfilePage />} /></Routes>
  </MemoryRouter>,
);
const renderSettings = () => render(
  <MemoryRouter initialEntries={['/organizer/profile/settings']}>
    <Routes>
      <Route path="/organizer/profile/settings" element={<OrganizerProfileSettingsPage />} />
      <Route path="/login" element={<div>Login page</div>} />
    </Routes>
  </MemoryRouter>,
);

describe('PRD 306 organizer profile error handling', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('public: network failure shows full-screen error with Retry, not Not Found; retry recovers', async () => {
    let calls = 0;
    mocks.get.mockImplementation((url: string) => {
      if (url === '/organizers/7/events') return Promise.resolve({ data: { events: [], total: 0 } });
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error('Network Error'))
        : Promise.resolve({ data: { data: PROFILE } });
    });
    renderPublic();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load|something went wrong/i);
    expect(screen.queryByText(/organizer not found/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
  });

  it('public: 404 shows Organizer not found with a back link', async () => {
    mocks.get.mockRejectedValue(err(404, { message: 'Not found' }));
    renderPublic();
    expect(await screen.findByText(/organizer not found/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to browse events/i })).toHaveAttribute('href', '/events');
  });

  it('public: events failure notifies but keeps profile; empty events is a friendly empty state', async () => {
    mocks.get.mockImplementation((url: string) => (url.endsWith('/events')
      ? Promise.reject(new Error('Network Error'))
      : Promise.resolve({ data: { data: PROFILE } })));
    const { unmount } = renderPublic();
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
      expect.any(String), expect.stringMatching(/events/i), 'error'));
    unmount();

    mocks.get.mockImplementation((url: string) => (url.endsWith('/events')
      ? Promise.resolve({ data: { events: [], total: 0 } })
      : Promise.resolve({ data: { data: PROFILE } })));
    renderPublic();
    expect(await screen.findByText(/no events yet/i)).toBeInTheDocument();
  });

  it('edit: 401 on load redirects to login; 403 shows Access Denied with back link', async () => {
    mocks.get.mockRejectedValue(err(401));
    const { unmount } = renderEdit();
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    unmount();

    mocks.get.mockRejectedValue(err(403));
    renderEdit();
    expect(await screen.findByText(/access denied/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to my profile/i })).toBeInTheDocument();
  });

  it('edit: empty display name highlights the field, shows inline error, does not submit', async () => {
    mocks.get.mockResolvedValue({ data: { data: PROFILE } });
    renderEdit();
    const name = await screen.findByLabelText(/display name/i) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('Lagos Live'));
    fireEvent.change(name, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));
    expect(await screen.findByText(/display name is required/i)).toBeInTheDocument();
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it('edit: server 422 maps to the invalid field inline', async () => {
    mocks.get.mockResolvedValue({ data: { data: PROFILE } });
    mocks.patch.mockRejectedValue(err(422, { errors: { bio: ['The bio must not be greater than 500 characters.'] } }));
    renderEdit();
    const name = await screen.findByLabelText(/display name/i) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('Lagos Live'));
    fireEvent.change(name, { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));
    expect(await screen.findByText(/bio must not be greater/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^bio$/i)).toHaveAttribute('aria-invalid', 'true');
  });

  it('edit: 500 on save shows dismissible banner with Retry and keeps form data', async () => {
    mocks.get.mockResolvedValue({ data: { data: PROFILE } });
    mocks.patch
      .mockRejectedValueOnce(err(500, { message: 'SQLSTATE[HY000] boom' }))
      .mockResolvedValueOnce({ data: { data: { ...PROFILE, displayName: 'Renamed' } } });
    renderEdit();
    const name = await screen.findByLabelText(/display name/i) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe('Lagos Live'));
    fireEvent.change(name, { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));
    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent(/something went wrong/i);
    expect(banner).not.toHaveTextContent(/SQLSTATE/);
    expect(name.value).toBe('Renamed');
    fireEvent.click(screen.getByRole('button', { name: /^retry$/i }));
    expect(await screen.findByText('Public profile page')).toBeInTheDocument();
  });

  it('edit: oversized avatar gives the specific reason; upload shows a progress indicator', async () => {
    mocks.get.mockResolvedValue({ data: { data: PROFILE } });
    let resolveUpload: (v: any) => void = () => {};
    mocks.post.mockReturnValue(new Promise((res) => { resolveUpload = res; }));
    renderEdit();
    await screen.findByLabelText(/display name/i);
    const input = screen.getByLabelText(/avatar image/i) as HTMLInputElement;
    const big = new File(['x'.repeat(10)], 'big.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(/5MB/));
    expect(mocks.post).not.toHaveBeenCalled();

    const ok = new File(['x'], 'ok.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [ok] } });
    expect(await screen.findByRole('progressbar')).toBeInTheDocument();
    resolveUpload({ data: { avatarUrl: 'https://cdn.example/a.png' } });
    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
  });

  it('settings: 401 redirects to login; 403 shows Access Denied', async () => {
    mocks.get.mockRejectedValue(err(401));
    const { unmount } = renderSettings();
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    unmount();
    mocks.get.mockRejectedValue(err(403));
    renderSettings();
    expect(await screen.findByText(/access denied/i)).toBeInTheDocument();
  });

  it('settings: failed save reverts the toggle and notifies', async () => {
    mocks.get.mockResolvedValue({ data: { data: SETTINGS } });
    mocks.put.mockRejectedValue(new Error('Network Error'));
    renderSettings();
    const toggle = await screen.findByRole('checkbox', { name: /^public profile/i }) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(true));
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /save settings/i }));
    await waitFor(() => expect(toggle.checked).toBe(true));
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringMatching(/connection|try again/i));
  });
});
