import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import SummaryCards from '../SummaryCards';
import ActivityFeed from '../ActivityFeed';
import RecommendationsCarousel from '../RecommendationsCarousel';
import EventSection from '../../../tickets/components/EventSection';
import TicketCard from '../../../checkout/components/TicketCard';
import { DeliveryStatusBadge } from '../../../delivery/components/DeliveryStatusBadge';
import { DeliveryTimeline } from '../../../delivery/components/DeliveryTimeline';
import QRCodeDisplay from '../../../checkout/components/QRCodeDisplay';

vi.mock('../../../checkout/services/ticketDeliveryService', () => ({
  downloadTicketPdf: vi.fn().mockResolvedValue(undefined),
  addToWallet: vi.fn().mockResolvedValue(undefined),
}));

describe('PRD 176 dashboard/ticket components', () => {
  it('SummaryCards renders 4 metrics incl. totalSpent, loading + error retry', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<SummaryCards totalTickets={4} upcomingEventsCount={2} pastEventsCount={1} totalSpent={15000} currency="NGN" />);
    expect(screen.getByText('Total Tickets')).toBeInTheDocument();
    expect(screen.getByText(/15,000/)).toBeInTheDocument();
    rerender(<SummaryCards loading />);
    expect(screen.getAllByRole('status').length).toBe(4);
    rerender(<SummaryCards error="Boom" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('ActivityFeed links to ticket detail with tier + delivery badge; empty state', () => {
    render(<MemoryRouter><ActivityFeed items={[{ id: 5, eventTitle: 'Lagos Live', tierName: 'VIP', purchasedAt: '2026-12-01T00:00:00Z', deliveryStatus: 'sent', reference: 'TKT-5' }]} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /Lagos Live/ })).toHaveAttribute('href', '/my-tickets/5');
    expect(screen.getByText(/VIP/)).toBeInTheDocument();
    // Delivery state is labelled as delivery (same pin as
    // attendeeSliceA20261230), not a bare 'Sent'.
    expect(screen.getByText('Delivery: sent')).toBeInTheDocument();
    render(<MemoryRouter><ActivityFeed items={[]} /></MemoryRouter>);
    expect(screen.getByText('No tickets yet')).toBeInTheDocument();
  });

  it('RecommendationsCarousel renders View Event links and empty state', () => {
    render(<MemoryRouter><RecommendationsCarousel events={[{ id: 9, title: 'New Show', startDatetime: '2027-01-01T10:00:00Z' }]} /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'View event: New Show' })).toHaveAttribute('href', '/events/new-show-9');
    render(<MemoryRouter><RecommendationsCarousel events={[]} /></MemoryRouter>);
    expect(screen.getByText('No recommendations yet')).toBeInTheDocument();
  });

  it('EventSection collapses with aria-expanded', () => {
    render(<EventSection event={{ title: 'Lagos Live', venue: 'Eko Hall' }} tickets={[1, 2]}><p>ticket rows</p></EventSection>);
    const btn = screen.getByRole('button', { name: /Lagos Live/ });
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('2 tickets')).toBeInTheDocument();
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('ticket rows')).not.toBeInTheDocument();
  });

  it('TicketCard: resend success only after callback resolves, failure shows error; held hides QR', async () => {
    const ticket = { id: 't1', eventId: 'e1', eventTitle: 'Show', eventDate: '2027-01-01T10:00:00Z', eventVenue: 'Hall', qrCodeData: 'payload', status: 'valid', code: 'TKT-1', deliveryStatus: 'failed' };
    const tier = { id: 1, name: 'GA', price: 0, currency: 'NGN' };
    const onResend = vi.fn().mockRejectedValue(new Error('Resend blocked'));
    const onViewDetails = vi.fn();
    const { rerender } = render(<TicketCard ticket={ticket} ticketTier={tier} lazyQr={false} onResend={onResend} onViewDetails={onViewDetails} />);
    expect(screen.getByText('Failed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View Details' }));
    expect(onViewDetails).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Resend blocked');
    expect(screen.queryByText(/resend queued/i)).not.toBeInTheDocument();
    rerender(<TicketCard ticket={{ ...ticket, fraudHeld: true }} ticketTier={tier} lazyQr={false} onResend={onResend} />);
    expect(screen.getByText('Ticket held for review')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /QR code/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend' })).toBeDisabled();
  });

  it('DeliveryStatusBadge colors/labels, QRCodeDisplay, DeliveryTimeline states', () => {
    render(<><DeliveryStatusBadge status="pending" /><DeliveryStatusBadge status="failed" /></>);
    expect(screen.getByText('Pending').className).toMatch(/amber/);
    expect(screen.getByText('Failed').className).toMatch(/red/);
    render(<QRCodeDisplay qrCodeData="payload-1" size={120} label="Ticket QR" />);
    expect(screen.getByRole('img', { name: 'Ticket QR' })).toBeInTheDocument();
    render(<DeliveryTimeline deliveryHistory={[{ id: 1, status: 'failed', channel: 'email', created_at: '2026-12-01T10:00:00Z', error_message: 'SMTP down' }]} />);
    expect(screen.getByText(/email delivery/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /error details/i }));
    expect(screen.getByText('SMTP down')).toBeInTheDocument();
    render(<DeliveryTimeline deliveryHistory={[]} />);
    expect(screen.getByText(/No delivery attempts/)).toBeInTheDocument();
  });
});
