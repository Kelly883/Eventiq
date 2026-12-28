import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  listSettings: vi.fn(),
  updateSetting: vi.fn(),
}));
vi.mock('../../../admin/services/apiClient', () => ({
  adminApi: { listSettings: mocks.listSettings, updateSetting: mocks.updateSetting },
}));

// @ts-ignore JS component
import CommissionRateCard from '../CommissionRateCard';

const setting = {
  id: 7,
  settingKey: 'payments.platform_commission_percentage',
  settingValue: 10,
  category: 'payments',
  valueType: 'number',
  isEditable: true,
};

const renderCard = () => render(<MemoryRouter><CommissionRateCard /></MemoryRouter>);

describe('CommissionRateCard (admin settlements)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  it('shows the current rate from Admin Settings and links there', async () => {
    mocks.listSettings.mockResolvedValue({ data: [setting] });
    renderCard();
    expect(await screen.findByText('10%')).toBeInTheDocument();
    expect(mocks.listSettings).toHaveBeenCalledWith({ category: 'payments', perPage: 50 });
    expect(screen.getByRole('link', { name: 'Admin Settings' }))
      .toHaveAttribute('href', '/admin/settings?category=payments');
  });

  it('saves a new rate through the same setting key', async () => {
    mocks.listSettings.mockResolvedValue({ data: [setting] });
    mocks.updateSetting.mockResolvedValue({ ...setting, settingValue: 12.5 });
    renderCard();
    const input = await screen.findByLabelText('New rate (%)');
    fireEvent.change(input, { target: { value: '12.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save commission' }));
    await waitFor(() => expect(mocks.updateSetting)
      .toHaveBeenCalledWith('payments.platform_commission_percentage', 12.5));
    expect(await screen.findByText('Platform commission updated to 12.5%.')).toBeInTheDocument();
    expect(screen.getByText('12.5%')).toBeInTheDocument();
  });

  it('rejects out-of-range rates without calling the API', async () => {
    mocks.listSettings.mockResolvedValue({ data: [setting] });
    renderCard();
    const input = await screen.findByLabelText('New rate (%)');
    fireEvent.change(input, { target: { value: '150' } });
    expect(screen.getByRole('button', { name: 'Save commission' })).toBeDisabled();
    expect(screen.getByText('Enter a percentage between 0 and 100.')).toBeInTheDocument();
    expect(mocks.updateSetting).not.toHaveBeenCalled();
  });

  it('shows the 10% platform default honestly when the setting is unseeded', async () => {
    mocks.listSettings.mockResolvedValue({ data: [] });
    renderCard();
    expect(await screen.findByText(/has not been seeded yet/)).toBeInTheDocument();
    expect(screen.getByText('10%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save commission' })).toBeDisabled();
  });

  it('surfaces maker-checker pending approval and keeps the current rate', async () => {
    mocks.listSettings.mockResolvedValue({ data: [setting] });
    mocks.updateSetting.mockResolvedValue({ pendingApproval: true, message: 'Needs second approval.' });
    renderCard();
    const input = await screen.findByLabelText('New rate (%)');
    fireEvent.change(input, { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save commission' }));
    expect(await screen.findByText(/second admin can approve/i)).toBeInTheDocument();
    expect(screen.getByText('10%')).toBeInTheDocument();
  });
});
