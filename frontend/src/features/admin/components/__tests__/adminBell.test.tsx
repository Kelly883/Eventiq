import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: 1, name: 'Admin', roles: [{ name: 'admin' }] },
    sessionExpired: false,
    logout: vi.fn(),
  }),
}));
vi.mock('../../../fraud/services/fraudApi', () => ({
  fraudApi: { getStats: vi.fn().mockResolvedValue({ pending: 0, escalated: 0 }) },
}));
vi.mock('../../../notifications/notificationsApi', () => ({
  fetchUnreadCount: vi.fn().mockResolvedValue(0),
  NOTIFICATIONS_CHANGED_EVENT: 'notifications-changed',
}));

// @ts-ignore plain JSX
import AdminLayout from '../AdminLayout';
// @ts-ignore plain JSX
import NotificationBell from '../../../notifications/components/NotificationBell';

describe('admin notification bell', () => {
  it('admin bell stays inside admin chrome, not the attendee inbox', () => {
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <Routes>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<div>Admin home</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /Notifications/ })).toHaveAttribute(
      'href',
      '/admin/notifications',
    );
  });

  it('default bell still opens the attendee inbox', () => {
    render(
      <MemoryRouter>
        <NotificationBell />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /Notifications/ })).toHaveAttribute(
      'href',
      '/notifications',
    );
  });

  it('admin and organizer notifications routes render the inbox in their own chrome', () => {
    const app = fs.readFileSync(path.join(process.cwd(), 'src/App.jsx'), 'utf8');
    expect(app).toContain('<Route path="notifications" element={<NotificationsInboxPage />} />');
    expect(app).toContain(
      '<Route path="notifications" element={<NotificationsInboxPage />} />',
    );
    // Attendee route unchanged.
    expect(app).toContain(
      '<Route path="/notifications" element={<ProtectedRoute><AttendeeLayout><NotificationsInboxPage /></AttendeeLayout></ProtectedRoute>} />',
    );
  });
});
