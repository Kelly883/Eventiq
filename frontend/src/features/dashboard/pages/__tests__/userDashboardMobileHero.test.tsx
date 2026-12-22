import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect } from 'vitest';
import { DashboardHeader } from '../../components/dashboard/DashboardHeader';
// @ts-expect-error JSX component without types
import GettingStarted from '../../components/dashboard/GettingStarted';

describe('user dashboard mobile hero (Kelechi screenshots)', () => {
  it('attendee hero: gradient, subtitle wraps, badges compact inline, not sticky on mobile', () => {
    render(<MemoryRouter><DashboardHeader user={{ name: 'kelechi' }} variant="attendee" /></MemoryRouter>);
    const header = screen.getByRole('banner');
    expect(header.className).toMatch(/bg-gradient-to-br/);
    expect(header.className).toMatch(/from-indigo-700/);
    expect(header.className).not.toMatch(/(^|\s)sticky(\s|$)/);
    expect(header.className).toMatch(/md:sticky/);
    const subtitle = screen.getByText(/Your tickets, upcoming events, and account in one place\./);
    expect(subtitle.className).not.toMatch(/truncate/);
    expect(subtitle.className).toMatch(/break-words|whitespace-normal/);
    const badges = screen.getByTestId('dashboard-status-badges');
    expect(badges.className).toMatch(/flex-row/);
    expect(badges.className).toMatch(/flex-wrap/);
    expect(badges).toHaveTextContent('Live');
    expect(badges).toHaveTextContent('Online');
    for (const el of Array.from(badges.children)) {
      expect((el as HTMLElement).className).toMatch(/w-fit|self-start/);
      expect((el as HTMLElement).className).not.toMatch(/w-full/);
    }
    // actions sit side by side on mobile instead of two full-width rows
    const actions = screen.getByTestId('dashboard-hero-actions');
    expect(actions.className).toMatch(/grid-cols-2|flex-row/);
  });

  it('getting started: steps collapsed on mobile behind a toggle, visible on desktop', () => {
    render(<GettingStarted steps={[
      { title: 'Browse Events', description: 'Find events', completed: false },
      { title: 'Purchase Your First Ticket', description: 'Book', completed: false },
    ]} onDismiss={() => {}} />);
    const steps = screen.getByTestId('getting-started-steps');
    expect(steps.className).toMatch(/hidden/);
    expect(steps.className).toMatch(/sm:flex/);
    const toggle = screen.getByRole('button', { name: /show steps/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByTestId('getting-started-steps').className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(screen.getByRole('button', { name: /hide steps/i })).toHaveAttribute('aria-expanded', 'true');
  });
});
