import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.apiGet, post: mocks.apiPost },
  showToast: vi.fn(),
}));

// @ts-ignore plain JSX modules
import OrganizerVerificationPage from '../pages/OrganizerVerificationPage';
// @ts-ignore plain JSX modules
import AdminOrganizersPage from '../pages/AdminOrganizersPage';

const tier1 = {
  verificationStatus: 'verified', tier: 1, tierLabel: 'Tier 1 — Phone + bank verified',
  phoneVerified: true, bankVerified: true, identityVerified: false, kybVerified: false,
  kycStatus: 'not_started', kybStatus: 'not_started', amlStatus: 'not_screened',
  salesCapMinor: null, payoutLimitMinor: 100000000, currency: 'NGN',
  payoutEligible: true, reasons: ['identity_not_verified'],
  nextStep: 'Verify BVN or NIN to reach Tier 2 and raise your payout limit.',
};

beforeEach(() => { vi.clearAllMocks(); });

describe('KYC/KYB verification page', () => {
  it('Tier 1 sees BVN/NIN form, submits with consent, never echoes number', async () => {
    mocks.apiGet.mockResolvedValue({ data: tier1 });
    mocks.apiPost.mockResolvedValue({ data: { message: 'Identity verified. You are now Tier 2.' } });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    expect(await screen.findByText(/Tier 2 — Verify your identity/)).toBeInTheDocument();
    expect(screen.getByText(/never stored by EventIQ/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/BVN \(11 digits\)/), { target: { value: '12345678901' } });
    fireEvent.change(screen.getByLabelText(/Legal name/), { target: { value: 'Adewale Bello' } });
    fireEvent.change(screen.getByLabelText(/Date of birth/), { target: { value: '1990-05-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify identity' }));
    await waitFor(() => expect(mocks.apiPost).toHaveBeenCalledWith(
      '/organizers/me/verification/identity',
      expect.objectContaining({ type: 'bvn', consent: true }),
    ));
    expect(await screen.findByText(/You are now Tier 2/)).toBeInTheDocument();
    expect((screen.getByLabelText(/BVN \(11 digits\)/) as HTMLInputElement).value).toBe('');
  });

  it('Tier 2 sees KYB form', async () => {
    mocks.apiGet.mockResolvedValue({
      data: { ...tier1, tier: 2, identityVerified: true, reasons: ['kyb_not_verified'] },
    });
    render(<MemoryRouter><OrganizerVerificationPage /></MemoryRouter>);
    expect(await screen.findByText(/Tier 3 — Verify your business/)).toBeInTheDocument();
    expect(screen.getByLabelText(/CAC RC number/)).toBeInTheDocument();
    expect(screen.getByLabelText(/TIN/)).toBeInTheDocument();
  });
});

describe('admin KYC review queue', () => {
  it('lists manual checks masked and approves with reason', async () => {
    mocks.apiGet.mockImplementation((url: string) => Promise.resolve({
      data: url.includes('verification-checks')
        ? { data: [{ id: 7, organizerId: 3, organizerName: 'Adewale Bello', type: 'identity_bvn',
            provider: 'sandbox', status: 'manual_review', subjectLast4: '9999',
            resultCode: 'sandbox_manual_review', riskLevel: 'medium', metadata: {} }] }
        : { data: [{ id: 3, displayName: 'Adewale Bello', verificationStatus: 'verified',
            tier: 1, amlStatus: 'review', payoutEligible: false }] },
    }));
    mocks.apiPost.mockResolvedValue({ data: { message: 'Check approved.' } });
    // Check decisions now ask for confirmation before posting.
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<MemoryRouter><AdminOrganizersPage /></MemoryRouter>);
    expect(await screen.findByText(/checks awaiting review \(1\)/)).toBeInTheDocument();
    expect(screen.getByText(/••••9999/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Decision reason/), { target: { value: 'Docs checked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve check' }));
    await waitFor(() => expect(mocks.apiPost).toHaveBeenCalledWith(
      '/admin/organizers/3/verification-checks/7/review',
      { decision: 'approve', reason: 'Docs checked' },
    ));
  });
});
