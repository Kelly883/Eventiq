import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPatch = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    patch: (...args: unknown[]) => apiPatch(...args),
  },
  showToast: vi.fn(),
}));

import AccessibilitySettingsPage from '../pages/AccessibilitySettingsPage';

describe('AccessibilitySettingsPage load failure', () => {
  beforeEach(() => {
    apiGet.mockReset();
    apiPatch.mockReset();
  });

  it('blocks the form (no save of defaults) and offers retry', async () => {
    apiGet.mockRejectedValue(new Error('boom'));
    render(<AccessibilitySettingsPage />);

    expect(await screen.findByRole('alert')).toHaveTextContent(/Unable to load accessibility preferences/);
    // The defaults form must not be editable/savable over real prefs.
    expect(screen.queryByRole('button', { name: 'Save preferences' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Font size')).not.toBeInTheDocument();
    expect(apiPatch).not.toHaveBeenCalled();

    // Retry reloads and then shows the real form.
    apiGet.mockResolvedValue({ data: { fontSize: 18, highContrast: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Save preferences' })).toBeInTheDocument();
    expect(screen.getByLabelText('Font size')).toHaveValue('18');
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  });
  it('loaded page: indigo theme, EventIQ branding, labelled sample preview (no Lorem ipsum)', async () => {
    apiGet.mockResolvedValue({ data: { fontSize: 16 } });
    render(<AccessibilitySettingsPage />);
    expect(await screen.findByText(/Sample heading: events near you/)).toBeInTheDocument();
    expect(screen.getByText('Sample content')).toBeInTheDocument();
    expect(screen.queryByText(/lorem ipsum/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Customize how EventIQ looks/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save preferences' })).toHaveClass('bg-indigo-600');
  });
});
