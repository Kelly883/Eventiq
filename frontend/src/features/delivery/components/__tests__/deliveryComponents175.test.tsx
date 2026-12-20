import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DeliveryStatusBadge } from '../DeliveryStatusBadge';
import { DeliveryMethodCard } from '../DeliveryMethodCard';
import { DeliveryTimeline } from '../DeliveryTimeline';
import { MetricCard } from '../MetricCard';
import { DeliveryMethodToggle } from '../DeliveryMethodToggle';
import QRCodeDisplay from '../QRCodeDisplay';
import * as barrel from '../../index';

describe('step 175 delivery components', () => {
  it('badge colors per status + unknown + loading', () => {
    const { rerender } = render(<DeliveryStatusBadge status="sent" />);
    expect(screen.getByText('Sent')).toHaveClass('bg-green-100');
    rerender(<DeliveryStatusBadge status="pending" />);
    expect(screen.getByText('Pending')).toHaveClass('bg-amber-100');
    rerender(<DeliveryStatusBadge status="failed" />);
    expect(screen.getByText('Failed')).toHaveClass('bg-red-100');
    rerender(<DeliveryStatusBadge status="bounced" />);
    expect(screen.getByText('Bounced')).toHaveClass('bg-orange-100');
    rerender(<DeliveryStatusBadge status={null} />);
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    rerender(<DeliveryStatusBadge status="sent" loading />);
    expect(screen.getByRole('status', { name: /loading delivery status/i })).toBeInTheDocument();
  });
  it('method card recipient/verification + toggle re-enable + verify', () => {
    const onToggle = vi.fn(); const onVerify = vi.fn();
    render(<DeliveryMethodCard method="email" isEnabled={false} isVerified={false}
      recipient="a@b.com" onToggle={onToggle} onVerify={onVerify} />);
    expect(screen.getByText(/Email: a@b\.com/)).toBeInTheDocument();
    const sw = screen.getByRole('switch', { name: /email delivery/i });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sw);
    expect(onToggle).toHaveBeenCalledWith(true);
  });
  it('toggle switch + Verify Now when unverified', () => {
    const onChange = vi.fn(); const onVerify = vi.fn();
    render(<DeliveryMethodToggle method="sms" isEnabled isVerified={false} onChange={onChange} onVerify={onVerify} />);
    fireEvent.click(screen.getByRole('button', { name: 'Verify Now' }));
    expect(onVerify).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('switch', { name: /sms delivery/i }));
    expect(onChange).toHaveBeenCalledWith(false);
  });
  it('timeline chronological, expandable error, empty/loading', () => {
    const history = [
      { id: 2, channel: 'email', status: 'failed', created_at: '2026-12-18T11:00:00Z', error_message: 'SMTP timeout' },
      { id: 1, channel: 'email', status: 'pending', created_at: '2026-12-18T10:00:00Z' },
    ];
    const { rerender } = render(<DeliveryTimeline deliveryHistory={history} />);
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Pending');
    expect(items[1]).toHaveTextContent('Failed');
    expect(screen.queryByText('SMTP timeout')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /show error details/i }));
    expect(screen.getByText('SMTP timeout')).toBeInTheDocument();
    rerender(<DeliveryTimeline deliveryHistory={[]} />);
    expect(screen.getByText(/no delivery attempts/i)).toBeInTheDocument();
    rerender(<DeliveryTimeline loading />);
    expect(screen.getByRole('status', { name: /loading delivery timeline/i })).toBeInTheDocument();
  });
  it('metric card trend + loading; QR renders + download; barrel complete', () => {
    const { rerender } = render(<MetricCard label="Tickets Delivered" value={1234} trend="up" trendPercent={4} />);
    expect(screen.getByText('1,234')).toBeInTheDocument();
    expect(screen.getByLabelText(/trend up 4 percent/i)).toBeInTheDocument();
    rerender(<MetricCard label="Tickets Delivered" value={0} loading />);
    expect(screen.getByRole('status', { name: /loading tickets delivered/i })).toBeInTheDocument();
    const onDownload = vi.fn();
    render(<QRCodeDisplay qrCodeData="EVQ-123" size={120} showDownload onDownload={onDownload} label="Ticket QR code" />);
    expect(screen.getByRole('img', { name: 'Ticket QR code' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /download qr code/i }));
    expect(onDownload).toHaveBeenCalledWith('EVQ-123');
    for (const name of ['DeliveryStatusBadge','DeliveryMethodCard','DeliveryTimeline','MetricCard','DeliveryMethodToggle','QRCodeDisplay']) {
      expect((barrel as Record<string, unknown>)[name], name).toBeDefined();
    }
  });
});
