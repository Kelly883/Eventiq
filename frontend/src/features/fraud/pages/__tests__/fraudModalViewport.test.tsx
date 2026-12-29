import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/fraudApi', () => ({
  fraudApi: { getAlert: vi.fn() },
  fraudErrorMessage: (_err: any, fallback: string) => fallback,
}));
vi.mock('../../../../lib/api', () => ({ showToast: vi.fn() }));

import { fraudApi } from '../../services/fraudApi';
// @ts-ignore JSX page
import FraudAlertReviewModal from '../FraudAlertReviewModal';
import { ConfirmationDialog } from '../../components/ConfirmationDialog';

const api = fraudApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
// Real alerts carry UUID ids — the long unbroken string in the title is
// exactly what used to blow the modal past the viewport width.
const ALERT = {
  id: '01a2be25-ec8c-7791-ad5e-5e3edf13093d',
  status: 'pending', risk_level: 'critical', risk_score: 92, factors: [],
  user: { id: 'a31dd9c4-1a4b-477c-bd04-5ebe58d61b17', name: 'Amina Bello', email: 'amina@example.com' },
  order: { id: 11, total: 25000, currency: 'NGN', status: 'paid', reference: 'ORD-11' },
  amount: 25000, currency: 'NGN', gateway: 'paystack',
  transaction_reference: 'TXN-7', event_type: 'payment_pattern_suspicious',
  device_fingerprint: 'fp_0123456789abcdef0123456789abcdef0123456789abcdef',
  created_at: '2026-12-18T10:00:00Z', reviewed_by: null, reviewed_at: null, review_note: null,
};

describe('fraud review modal viewport fit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getAlert.mockResolvedValue(ALERT);
  });

  it('caps height to the dynamic viewport minus backdrop padding and scrolls inside', async () => {
    render(
      <FraudAlertReviewModal
        alertId={ALERT.id}
        initialAlert={ALERT}
        onClose={vi.fn()}
        onReview={vi.fn()}
      />,
    );
    const dialog = await screen.findByRole('dialog');
    // 100dvh tracks the mobile browser chrome; 90vh does not, and the
    // calc() leaves room for the backdrop padding on every side.
    expect(dialog.className).toContain('max-h-[calc(100dvh-1.5rem)]');
    expect(dialog.className).toContain('sm:max-h-[calc(100dvh-2rem)]');
    expect(dialog.className).not.toContain('90vh');
    expect(dialog.className).toContain('overflow-y-auto');
    expect(dialog.className).toContain('overscroll-contain');
  });

  it('wraps the UUID title instead of overflowing, and keeps the close button reachable', async () => {
    render(
      <FraudAlertReviewModal
        alertId={ALERT.id}
        initialAlert={ALERT}
        onClose={vi.fn()}
        onReview={vi.fn()}
      />,
    );
    const title = await screen.findByRole('heading', { name: /fraud alert review/i });
    expect(title.className).toContain('min-w-0');
    expect(title.className).toContain('break-all');
    expect(screen.getByRole('button', { name: /close fraud alert review/i }).className)
      .toContain('shrink-0');
  });

  it('locks body scroll while open and restores it on unmount', async () => {
    const { unmount } = render(
      <FraudAlertReviewModal
        alertId={ALERT.id}
        initialAlert={ALERT}
        onClose={vi.fn()}
        onReview={vi.fn()}
      />,
    );
    await screen.findByRole('dialog');
    expect(document.body.style.overflow).toBe('hidden');
    unmount();
    expect(document.body.style.overflow).toBe('');
  });

  it('portals to body so an offset/transformed ancestor cannot push it off-screen', async () => {
    // On Kelechi's phone the dialog started ~42% across the screen
    // and ran off the right edge: rendered in place inside the admin
    // shell, a containing-block ancestor re-anchors `fixed inset-0`
    // away from the viewport. The portal must escape any such
    // ancestor, however it is transformed or width-constrained.
    const { container } = render(
      <div style={{ transform: 'translateX(150px)', width: '200px' }}>
        <FraudAlertReviewModal
          alertId={ALERT.id}
          initialAlert={ALERT}
          onClose={vi.fn()}
          onReview={vi.fn()}
        />
      </div>,
    );
    const dialog = await screen.findByRole('dialog');
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    // Width capped in vw units: never wider than the screen, even
    // if the backdrop were wider than the viewport.
    expect(dialog.className).toContain('max-w-[min(42rem,calc(100vw-1.5rem))]');
    expect(dialog.className).not.toContain('max-w-2xl');
  });

  it('confirmation dialog also fits the dynamic viewport and scrolls', () => {
    render(
      <ConfirmationDialog
        isOpen
        title="Approve this alert?"
        message="Approving lifts the fraud hold on this transaction. This outcome is final."
        confirmText="Approve alert"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.className).toContain('max-h-[calc(100dvh-2rem)]');
    expect(dialog.className).toContain('overflow-y-auto');
    expect(dialog.className).toContain('overscroll-contain');
    expect(dialog.className).toContain('max-w-[min(28rem,calc(100vw-1rem))]');
  });

  it('confirmation dialog portals to body out of the review modal backdrop', () => {
    const { container } = render(
      <div style={{ transform: 'translateX(150px)', backdropFilter: 'blur(4px)' }}>
        <ConfirmationDialog
          isOpen
          title="Allow this transaction?"
          message="Allowing lifts the fraud hold. This outcome is final."
          confirmText="Allow transaction"
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      </div>,
    );
    const dialog = screen.getByRole('alertdialog');
    expect(container.contains(dialog)).toBe(false);
    expect(dialog.parentElement?.parentElement).toBe(document.body);
  });
});
