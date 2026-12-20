import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import SettingCard from '../SettingCard';
import AccessibilityPreview from '../AccessibilityPreview';
import LocaleFormatPreview from '../LocaleFormatPreview';
import LanguageSelector from '../LanguageSelector';
import SyncStatusBadge from '../SyncStatusBadge';
import DeviceCard from '../DeviceCard';
import ColorBlindnessSimulator from '../ColorBlindnessSimulator';

describe('step 186 accessibility/localization components', () => {
  it('SettingCard renders label, description and control', () => {
    render(<SettingCard label="Font size" description="Base text" htmlFor="fs"><input id="fs" /></SettingCard>);
    expect(screen.getByLabelText('Font size')).toBeInTheDocument();
    expect(screen.getByText('Base text')).toBeInTheDocument();
  });

  it('AccessibilityPreview reflects fontSize and high contrast', () => {
    const { rerender } = render(<AccessibilityPreview fontSize={16} />);
    expect(screen.getByTestId('accessibility-preview-body')).toHaveStyle({ fontSize: '16px' });
    rerender(<AccessibilityPreview fontSize={24} highContrast colorBlindnessMode="protanopia" motionReduced />);
    const body = screen.getByTestId('accessibility-preview-body');
    expect(body).toHaveStyle({ fontSize: '24px', backgroundColor: '#000000', color: '#ffffff' });
    expect(body.className).toContain('transition-none');
    expect(document.querySelector('[data-color-blindness-mode="protanopia"]')).not.toBeNull();
  });

  it('ColorBlindnessSimulator passes through for none and filters otherwise', () => {
    const { rerender, container } = render(<ColorBlindnessSimulator mode="none"><span>hi</span></ColorBlindnessSimulator>);
    expect(container.querySelector('[data-color-blindness-mode]')).toBeNull();
    rerender(<ColorBlindnessSimulator mode="tritanopia"><span>hi</span></ColorBlindnessSimulator>);
    const wrap = container.querySelector('[data-color-blindness-mode="tritanopia"]') as HTMLElement;
    expect(wrap.style.filter).toContain('url(#cb-');
  });

  it('LocaleFormatPreview formats date/number/price and updates', () => {
    const now = new Date(2026, 0, 5, 14, 30);
    const { rerender } = render(<LocaleFormatPreview dateFormat="DD/MM/YYYY" timeFormat="24-hour" numberFormat="comma" currency="USD" language="en" now={now} />);
    expect(screen.getByText('05/01/2026')).toBeInTheDocument();
    expect(screen.getByText('1.234,56')).toBeInTheDocument();
    expect(screen.getByText(/99\.99/)).toBeInTheDocument();
    rerender(<LocaleFormatPreview dateFormat="MM/DD/YYYY" numberFormat="period" currency="USD" language="en" now={now} />);
    expect(screen.getByText('01/05/2026')).toBeInTheDocument();
    expect(screen.getByText('1,234.56')).toBeInTheDocument();
  });

  it('LanguageSelector click + arrow keys call onChange and mark current', () => {
    const onChange = vi.fn();
    const languages = [
      { code: 'en', label: 'English', nativeLabel: 'English', flag: '🇬🇧' },
      { code: 'es', label: 'Spanish', nativeLabel: 'Español', flag: '🇪🇸' },
      { code: 'fr', label: 'French', nativeLabel: 'Français', flag: '🇫🇷' },
    ];
    render(<LanguageSelector languages={languages} value="en" onChange={onChange} />);
    expect(screen.getByRole('radio', { name: /English/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: /Español/ }));
    expect(onChange).toHaveBeenCalledWith('es');
    fireEvent.keyDown(screen.getByRole('radio', { name: /English/ }), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('es');
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Español/ }));
  });

  it('SyncStatusBadge shows status, tooltip message', () => {
    render(<SyncStatusBadge status="pending" message="Syncs in ~5 min" />);
    const badge = screen.getByRole('status');
    expect(badge).toHaveTextContent(/Pending/);
    expect(badge).toHaveAttribute('title', 'Pending: Syncs in ~5 min');
  });

  it('DeviceCard shows info and wired actions; rename commits', () => {
    const onEdit = vi.fn(); const onRemove = vi.fn(); const onRename = vi.fn();
    render(<DeviceCard device={{ name: 'Pixel', type: 'phone', language: 'en', accessibility: { fontSize: 18, highContrast: true }, lastSyncTime: '2026-01-05T10:00:00Z', syncStatus: 'synced' }} onEdit={onEdit} onRemove={onRemove} onRename={onRename} />);
    expect(screen.getByText(/Font: 18px, High Contrast: On/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Synced/);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onEdit).toHaveBeenCalled(); expect(onRemove).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'Pixel 9' } });
    fireEvent.keyDown(screen.getByLabelText('Device name'), { key: 'Enter' });
    expect(onRename).toHaveBeenCalledWith(expect.objectContaining({ name: 'Pixel' }), 'Pixel 9');
  });

  it('DeviceCard without callbacks renders no dead action buttons', () => {
    render(<DeviceCard device={{ name: 'This device', type: 'desktop', syncStatus: 'error', syncMessage: 'Offline' }} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveAttribute('title', 'Sync error: Offline');
  });
});
