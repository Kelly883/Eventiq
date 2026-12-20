import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), patch: vi.fn() },
  showToast: vi.fn(),
}));
import { api } from '../../../lib/api';
// @ts-ignore JSX page
import LanguagePreferencePage from '../pages/LanguagePreferencePage';
// @ts-ignore
import AccessibilitySettingsPage from '../pages/AccessibilitySettingsPage';
const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

describe('step 214 settings pages', () => {
  beforeEach(() => vi.clearAllMocks());
  it('language page exposes currency/number controls and saves them', async () => {
    mockedApi.get.mockResolvedValue({ data: { language: 'en', region: 'NG', dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour', currency: 'NGN', numberFormat: 'period', rtlEnabled: false } });
    mockedApi.patch.mockResolvedValue({ data: {} });
    render(<LanguagePreferencePage />);
    expect(await screen.findByLabelText('Currency display')).toHaveValue('NGN');
    fireEvent.change(screen.getByLabelText('Currency display'), { target: { value: 'USD' } });
    fireEvent.change(screen.getByLabelText('Number format'), { target: { value: 'comma' } });
    expect(screen.getByLabelText('Date format')).toHaveValue('DD/MM/YYYY');
    fireEvent.click(screen.getByRole('button', { name: 'Save preferences' }));
    await vi.waitFor(() => expect(mockedApi.patch).toHaveBeenCalledWith(
      '/users/me/language-preferences/update',
      expect.objectContaining({ currency: 'USD', numberFormat: 'comma' }),
    ));
  });
  it('accessibility page has keyboard shortcuts reference', async () => {
    mockedApi.get.mockResolvedValue({ data: {} });
    render(<AccessibilitySettingsPage />);
    expect(await screen.findByText('Keyboard shortcuts')).toBeInTheDocument();
    expect(screen.getByText(/move between controls/)).toBeInTheDocument();
  });
});
