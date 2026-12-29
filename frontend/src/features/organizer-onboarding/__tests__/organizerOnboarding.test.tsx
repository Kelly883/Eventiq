import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: null as unknown,
  refreshAuth: vi.fn(async () => {}),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  showToast: vi.fn(),
  eventContext: {} as Record<string, unknown>,
}));

vi.mock('../../../lib/api', () => ({
  api: { get: mocks.apiGet, post: mocks.apiPost },
  showToast: mocks.showToast,
}));

vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: mocks.user, refreshAuth: mocks.refreshAuth, logout: vi.fn(), organizerId: 7 }),
}));

vi.mock('../../notifications/components/NotificationBell', () => ({
  default: () => <span>bell</span>,
}));
vi.mock('../../checkout/components/CartNavLink', () => ({
  default: ({ className }: any) => (
    <a href="/cart" className={typeof className === 'string' ? className : undefined}>Cart</a>
  ),
}));
vi.mock('../../common/components/BrandLogo', () => ({
  default: () => <span>EventIQ</span>,
}));
vi.mock('../../venue-staff/components/VenueStaffManager', () => ({
  default: () => <div>venue staff</div>,
}));
vi.mock('../../events/components/OrganizerEventLayout', () => ({
  useEventContext: () => mocks.eventContext,
}));

// @ts-ignore plain JSX modules
import Header from '../../homepage/Header';
// @ts-ignore plain JSX modules
import AttendeeLayout from '../../dashboard/components/AttendeeLayout';
// @ts-ignore plain JSX modules
import AccountDropdown from '../../dashboard/components/dashboard/AccountDropdown';
// @ts-ignore plain JSX modules
import BecomeOrganizerPage from '../pages/BecomeOrganizerPage';
// @ts-ignore plain JSX modules
import OrganizerVerificationPage from '../pages/OrganizerVerificationPage';
// @ts-ignore plain JSX modules
import AdminOrganizersPage from '../pages/AdminOrganizersPage';
// @ts-ignore plain JSX modules
import VerificationBanner from '../components/VerificationBanner';
// @ts-ignore plain JSX modules
import OrganizerEventOverviewPage from '../../events/pages/OrganizerEventOverviewPage';
// @ts-ignore plain JS modules
import { organizerEntry } from '../utils/organizerEntry';
// @ts-ignore plain JS modules
import { eventStatusLabel } from '../../events/utils/eventFormErrors';

const userWithRoles = (...roles: string[]) => ({
  name: 'Test User',
  email: 'test@example.com',
  roles: roles.map((name) => ({ name })),
});

const unverified = {
  verificationStatus: 'unverified',
  phoneVerified: false,
  bankVerified: false,
  verifiedAt: null,
  salesCapMinor: 50000000,
  currency: 'NGN',
  payoutEligible: false,
  reasons: ['Phone number not verified', 'Bank account not verified'],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = null;
  mocks.refreshAuth.mockResolvedValue(undefined);
});

describe('organizer entry points by role', () => {
  it('routes guests and attendees to onboarding, organizers to create', () => {
    expect(organizerEntry(null)).toEqual({
      to: '/dashboard/become-organizer', label: 'Become an organizer',
    });
    expect(organizerEntry(userWithRoles('attendee'))).toEqual({
      to: '/dashboard/become-organizer', label: 'Become an organizer',
    });
    expect(organizerEntry(userWithRoles('organizer'))).toEqual({
      to: '/organizer/events/create', label: 'Create event',
    });
    // Admin + organizer keeps organizer entry (admin access is separate).
    expect(organizerEntry(userWithRoles('admin', 'organizer')).to)
      .toBe('/organizer/events/create');
  });

  it.each([
    [null, 'Become an organizer', '/dashboard/become-organizer'],
    [['attendee'], 'Become an organizer', '/dashboard/become-organizer'],
    [['organizer'], 'Create event', '/organizer/events/create'],
    [['admin', 'organizer'], 'Create event', '/organizer/events/create'],
    [['admin'], 'Become an organizer', '/dashboard/become-organizer'],
  ])('homepage header for roles %j shows %s', (roles, label, href) => {
    mocks.user = roles ? userWithRoles(...(roles as string[])) : null;
    render(<MemoryRouter><Header /></MemoryRouter>);
    const links = screen.getAllByRole('link', { name: label as string });
    expect(links.length).toBeGreaterThanOrEqual(1);
    links.forEach((link) => expect(link).toHaveAttribute('href', href));
  });

  it('attendee shell: Become/Create live in account menu, dashboards in top bar', () => {
    mocks.user = userWithRoles('attendee');
    const { unmount } = render(
      <MemoryRouter><AttendeeLayout><p>page</p></AttendeeLayout></MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('menuitem', { name: /Become an organizer/ }))
      .toHaveAttribute('href', '/dashboard/become-organizer');
    expect(screen.queryByRole('menuitem', { name: /Create event/ })).not.toBeInTheDocument();
    unmount();

    mocks.user = userWithRoles('admin', 'organizer');
    render(<MemoryRouter><AttendeeLayout><p>page</p></AttendeeLayout></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getByRole('menuitem', { name: /Create event/ }))
      .toHaveAttribute('href', '/organizer/events/create');
    expect(screen.getByRole('link', { name: 'Organizer Dashboard' })).toBeInTheDocument();
    // Admin access is kept alongside organizer access.
    expect(screen.getByRole('link', { name: 'Admin' })).toHaveAttribute('href', '/admin');
    expect(screen.queryByRole('menuitem', { name: /Become an organizer/ })).not.toBeInTheDocument();
  });

  it('account menu (mobile path): non-organizer sees Become, organizer sees Create', () => {
    mocks.user = userWithRoles('attendee');
    const { unmount } = render(<MemoryRouter><AccountDropdown /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByRole('menuitem', { name: /Become an organizer/ }))
      .toHaveAttribute('href', '/dashboard/become-organizer');
    unmount();

    mocks.user = userWithRoles('organizer');
    render(<MemoryRouter><AccountDropdown /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByRole('menuitem', { name: /Create event/ }))
      .toHaveAttribute('href', '/organizer/events/create');
    expect(screen.queryByRole('menuitem', { name: /Become an organizer/ }))
      .not.toBeInTheDocument();
  });
});

describe('become organizer flow', () => {
  const renderBecome = (initial = '/dashboard/become-organizer') => render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route path="/dashboard/become-organizer" element={<BecomeOrganizerPage />} />
        <Route path="/dashboard/organizer" element={<p>organizer dashboard</p>} />
        <Route path="/organizer/events/create" element={<p>create event page</p>} />
      </Routes>
    </MemoryRouter>,
  );

  it('explains Tier 0 terms, posts become, refreshes roles, lands on organizer dashboard', async () => {
    mocks.user = userWithRoles('attendee');
    mocks.apiPost.mockResolvedValue({
      data: {
        message: 'Welcome aboard',
        organizer: { id: 7, displayName: 'Test User', verificationStatus: 'unverified' },
        roles: ['attendee', 'organizer'],
      },
    });
    renderBecome();
    expect(screen.getByText(/First event is admin-reviewed/)).toBeInTheDocument();
    expect(screen.getByText(/₦500,000 sales cap/)).toBeInTheDocument();
    expect(screen.getByText(/Payouts after verification/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create my organizer account' }));
    await waitFor(() => expect(screen.getByText('organizer dashboard')).toBeInTheDocument());
    expect(mocks.apiPost).toHaveBeenCalledWith('/organizers/become');
    expect(mocks.refreshAuth).toHaveBeenCalled();
  });

  it('surfaces API errors and stays on the page', async () => {
    mocks.user = userWithRoles('attendee');
    mocks.apiPost.mockRejectedValue({
      response: { status: 409, data: { message: 'You are already an organizer.' } },
    });
    renderBecome();
    fireEvent.click(screen.getByRole('button', { name: 'Create my organizer account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You are already an organizer.');
    expect(screen.queryByText('organizer dashboard')).not.toBeInTheDocument();
  });

  it('forwards existing organizers to create when intent=create', async () => {
    mocks.user = userWithRoles('organizer');
    renderBecome('/dashboard/become-organizer?intent=create');
    expect(await screen.findByText('create event page')).toBeInTheDocument();
    expect(mocks.apiPost).not.toHaveBeenCalled();
  });
});

describe('verification page', () => {
  it('shows Tier 0 status, cap, reasons and both forms when unverified', async () => {
    mocks.apiGet.mockResolvedValue({ data: unverified });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    expect(await screen.findByText('Tier 0 — Unverified')).toBeInTheDocument();
    expect(screen.getByText(/₦500,000 until you are verified/)).toBeInTheDocument();
    expect(screen.getByText('Phone number not verified')).toBeInTheDocument();
    expect(screen.getByText(/Not eligible yet/)).toBeInTheDocument();
    expect(screen.getByLabelText('Phone number')).toBeInTheDocument();
    expect(screen.getByLabelText(/Account name/)).toBeInTheDocument();
    expect(screen.getByText(/must match the name on your EventIQ account/)).toBeInTheDocument();
    expect(mocks.apiGet).toHaveBeenCalledWith('/organizers/me/verification');
  });

  it('phone OTP: request then confirm posts to contract endpoints', async () => {
    mocks.apiGet
      .mockResolvedValueOnce({ data: unverified })
      .mockResolvedValue({ data: { ...unverified, phoneVerified: true, reasons: ['Bank account not verified'] } });
    mocks.apiPost.mockResolvedValue({ data: { message: 'Code sent' } });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText('Phone number'), {
      target: { value: '08031234567' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByLabelText('Verification code')).toBeInTheDocument();
    expect(mocks.apiPost).toHaveBeenCalledWith(
      '/organizers/me/verification/phone/request', { phone: '08031234567' },
    );
    fireEvent.change(screen.getByLabelText('Verification code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm code' }));
    await waitFor(() => expect(mocks.apiPost).toHaveBeenCalledWith(
      '/organizers/me/verification/phone/confirm',
      { phone: '08031234567', code: '123456' },
    ));
    expect(await screen.findByText('Phone: Verified')).toBeInTheDocument();
  });

  it('surfaces SMS-not-configured errors from the API', async () => {
    mocks.apiGet.mockResolvedValue({ data: unverified });
    mocks.apiPost.mockRejectedValue({
      response: { status: 503, data: { message: 'SMS is not configured on this server.' } },
    });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText('Phone number'), {
      target: { value: '08031234567' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText('SMS is not configured on this server.'))
      .toBeInTheDocument();
  });

  it('bank form posts gateway/bankCode/account and surfaces name mismatch', async () => {
    mocks.apiGet.mockResolvedValue({ data: { ...unverified, phoneVerified: true } });
    mocks.apiPost.mockRejectedValue({
      response: {
        status: 422,
        data: { message: 'Bank account name does not match your EventIQ account name.' },
      },
    });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText('Payment gateway'), {
      target: { value: 'flutterwave' },
    });
    fireEvent.change(screen.getByLabelText('Bank code'), { target: { value: '058' } });
    fireEvent.change(screen.getByLabelText('Account number'), { target: { value: '0123456789' } });
    fireEvent.change(screen.getByLabelText(/Account name/), { target: { value: 'Someone Else' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify bank account' }));
    expect(await screen.findByText('Bank account name does not match your EventIQ account name.'))
      .toBeInTheDocument();
    expect(mocks.apiPost).toHaveBeenCalledWith('/organizers/me/verification/bank', {
      gateway: 'flutterwave',
      bankCode: '058',
      accountNumber: '0123456789',
      accountName: 'Someone Else',
    });
  });

  it('verified state shows payout eligibility and hides forms', async () => {
    mocks.apiGet.mockResolvedValue({
      data: {
        verificationStatus: 'verified',
        phoneVerified: true,
        bankVerified: true,
        verifiedAt: '2026-12-20T10:00:00Z',
        salesCapMinor: null,
        currency: 'NGN',
        payoutEligible: true,
        reasons: [],
      },
    });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    expect(await screen.findByText(/You are verified and eligible for payouts/))
      .toBeInTheDocument();
    expect(screen.queryByLabelText('Phone number')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Account name/)).not.toBeInTheDocument();
  });

  it('pending state: both steps done but not yet verified', async () => {
    mocks.apiGet.mockResolvedValue({
      data: {
        ...unverified,
        verificationStatus: 'pending',
        phoneVerified: true,
        bankVerified: true,
        reasons: [],
      },
    });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    expect(await screen.findByText('Verification pending')).toBeInTheDocument();
    expect(screen.getByText(/being reviewed/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Phone number')).not.toBeInTheDocument();
  });

  it('load failure is an error with retry, not an empty state', async () => {
    mocks.apiGet.mockRejectedValue({ response: { status: 500, data: {} } });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Something went wrong/);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('verification banner', () => {
  it('links to verification when unverified, hides when verified+eligible', async () => {
    mocks.apiGet.mockResolvedValue({ data: unverified });
    const { unmount } = render(<MemoryRouter><VerificationBanner /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Verify to unlock payouts' }))
      .toHaveAttribute('href', '/organizer/verification');
    unmount();

    mocks.apiGet.mockResolvedValue({
      data: { ...unverified, verificationStatus: 'verified', payoutEligible: true },
    });
    render(<MemoryRouter><VerificationBanner /></MemoryRouter>);
    await waitFor(() => expect(mocks.apiGet).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('link', { name: /Verify/ })).not.toBeInTheDocument();
  });
});

describe('admin organizers', () => {
  const organizers = [
    { id: 1, displayName: 'Ada Events', email: 'ada@example.com', verificationStatus: 'verified', payoutEligible: true },
    { id: 2, displayName: 'Bola Shows', email: 'bola@example.com', verificationStatus: 'unverified', payoutEligible: false },
    { id: 3, displayName: 'Chidi Live', email: 'chidi@example.com', verificationStatus: 'fraud_hold', payoutEligible: false },
  ];

  it('lists organizers with status and fraud hold, actions require reason + confirm', async () => {
    mocks.apiGet.mockResolvedValue({ data: organizers });
    mocks.apiPost.mockResolvedValue({ data: { message: 'Fraud hold placed.' } });
    render(<MemoryRouter><AdminOrganizersPage /></MemoryRouter>);
    expect(await screen.findByText('Ada Events')).toBeInTheDocument();
    expect(screen.getByText('Tier 0 — Unverified')).toBeInTheDocument();
    expect(screen.getByText('On fraud hold')).toBeInTheDocument();
    expect(mocks.apiGet).toHaveBeenCalledWith('/admin/organizers');

    // Fraud-hold Bola (second row): open confirm, reason required.
    const holdButtons = screen.getAllByRole('button', { name: 'Place fraud hold' });
    fireEvent.click(holdButtons[1]);
    const confirm = screen.getByRole('button', { name: 'Confirm fraud hold' });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Reason/), {
      target: { value: 'Chargeback pattern under investigation' },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.apiPost).toHaveBeenCalledWith(
      '/admin/organizers/2/verification',
      { action: 'fraud_hold', reason: 'Chargeback pattern under investigation' },
    ));
    expect(await screen.findByText('Fraud hold placed.')).toBeInTheDocument();
  });

  it('clear fraud hold only offered for held organizers; revoke posts action', async () => {
    mocks.apiGet.mockResolvedValue({ data: organizers });
    mocks.apiPost.mockResolvedValue({ data: {} });
    render(<MemoryRouter><AdminOrganizersPage /></MemoryRouter>);
    await screen.findByText('Chidi Live');
    expect(screen.getAllByRole('button', { name: 'Clear fraud hold' })).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Revoke verification' })[0]);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Documents invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() => expect(mocks.apiPost).toHaveBeenCalledWith(
      '/admin/organizers/1/verification',
      { action: 'revoke', reason: 'Documents invalid' },
    ));
  });

  it('empty and error states are honest', async () => {
    mocks.apiGet.mockResolvedValue({ data: [] });
    const { unmount } = render(<MemoryRouter><AdminOrganizersPage /></MemoryRouter>);
    expect(await screen.findByText(/No organizers yet/)).toBeInTheDocument();
    unmount();

    mocks.apiGet.mockRejectedValue({ response: { status: 403, data: { message: 'Admins only.' } } });
    render(<MemoryRouter><AdminOrganizersPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Admins only.');
    expect(screen.queryByText(/No organizers yet/)).not.toBeInTheDocument();
  });
});

describe('pending_review event state', () => {
  it('eventStatusLabel reads Pending admin review regardless of dates', () => {
    const past = new Date('2020-01-01');
    expect(eventStatusLabel({ raw_status: 'pending_review', start_datetime: past.toISOString() }))
      .toBe('Pending admin review');
    expect(eventStatusLabel({ status: 'pending_review' })).toBe('Pending admin review');
  });

  it('event overview shows pending-review banner and no publish toggle', async () => {
    mocks.eventContext = {
      event: {
        id: 9, title: 'First Show', venue_name: 'Hall', start_date: '2027-01-01',
        raw_status: 'pending_review', status: 'pending_review',
      },
      eventId: '9',
      togglePublish: vi.fn(),
      togglingStatus: false,
    };
    render(<MemoryRouter><OrganizerEventOverviewPage /></MemoryRouter>);
    expect(screen.getByText(/Pending admin review\./)).toBeInTheDocument();
    expect(screen.getByText(/not on sale yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Publish event|Unpublish/ }))
      .not.toBeInTheDocument();
  });
});
