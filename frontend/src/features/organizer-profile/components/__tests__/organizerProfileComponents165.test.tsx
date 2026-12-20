import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll } from 'vitest';

// @ts-ignore JSX barrel
import { ProfileHeader, BrandingColorPicker, AvatarUploadField, SocialLinksForm, PrivacyToggle, AuditLogViewer } from '../index.js';

beforeAll(() => {
  // jsdom lacks object URLs.
  (URL as any).createObjectURL = vi.fn(() => 'blob:mock');
  (URL as any).revokeObjectURL = vi.fn();
});

describe('organizer profile components (PRD step 165)', () => {
  it('ProfileHeader shows avatar/name/bio, edit pencil only when editable', () => {
    const onEdit = vi.fn();
    const organizer = { displayName: 'Ada Events', bio: 'We party', avatarUrl: 'https://x.test/a.png',
      brandingColors: { primaryColor: '#112233', accentColor: 'not-a-color' } };
    const { rerender } = render(<ProfileHeader organizer={organizer} isEditable onEditClick={onEdit} />);
    expect(screen.getByRole('heading', { name: 'Ada Events' })).toBeInTheDocument();
    expect(screen.getByText('We party')).toBeInTheDocument();
    expect(screen.getByAltText('Ada Events')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Edit profile' }));
    expect(onEdit).toHaveBeenCalled();
    rerender(<ProfileHeader organizer={organizer} isEditable={false} />);
    expect(screen.queryByRole('button', { name: 'Edit profile' })).not.toBeInTheDocument();
    rerender(<ProfileHeader organizer={null} />);
    expect(screen.getByText('Unknown Organizer')).toBeInTheDocument();
  });

  it('BrandingColorPicker previews, validates hex (3/6 only), syncs props', () => {
    const onChange = vi.fn();
    const { rerender } = render(<BrandingColorPicker primaryColor="#112233" accentColor="#445566" onChange={onChange} />);
    expect(screen.getByText('Preview')).toBeInTheDocument();
    const primaryText = screen.getAllByPlaceholderText('#4ecdc4')[0];
    fireEvent.change(primaryText, { target: { value: '#11223344' } }); // 8-digit: backend rejects
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid hex color');
    fireEvent.change(primaryText, { target: { value: '#aabbcc' } });
    expect(onChange).toHaveBeenLastCalledWith({ primaryColor: '#aabbcc', accentColor: '#445566' });
    rerender(<BrandingColorPicker primaryColor="#000000" accentColor="#445566" onChange={onChange} />);
    expect((screen.getAllByPlaceholderText('#4ecdc4')[0] as HTMLInputElement).value).toBe('#000000');
  });

  it('AvatarUploadField mounts, rejects bad type and oversize, accepts image to crop', () => {
    const onUpload = vi.fn();
    const { container } = render(<AvatarUploadField currentAvatarUrl={null} onUpload={onUpload} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toContain('image/png');
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Invalid file type/);
    const big = new File([new Uint8Array(6 * 1024 * 1024)], 'big.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [big] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Maximum size is 5MB/);
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    expect(screen.getByRole('dialog', { name: /Crop your avatar/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('SocialLinksForm validates URLs and emits updates without resetting typing', () => {
    const onChange = vi.fn();
    const { rerender } = render(<SocialLinksForm socialLinks={{}} onChange={onChange} />);
    const twitter = screen.getByLabelText(/Twitter/);
    fireEvent.change(twitter, { target: { value: 'not a url' } });
    expect(screen.getByRole('alert')).toHaveTextContent(/valid URL/);
    fireEvent.change(twitter, { target: { value: 'https://x.com/ada' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ twitter: 'https://x.com/ada' }));
    // Stale parent re-render (new object, old content) must not wipe typing.
    rerender(<SocialLinksForm socialLinks={{}} onChange={onChange} />);
    expect((screen.getByLabelText(/Twitter/) as HTMLInputElement).value).toBe('https://x.com/ada');
    for (const label of [/Instagram/, /LinkedIn/, /YouTube/]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
  });

  it('PrivacyToggle fires boolean onChange', () => {
    const onChange = vi.fn();
    render(<PrivacyToggle label="Public email" description="Show email" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('AuditLogViewer empty state and object-safe rows', () => {
    const { rerender } = render(<AuditLogViewer auditLogs={[]} />);
    expect(screen.getByText('No changes yet.')).toBeInTheDocument();
    rerender(<AuditLogViewer auditLogs={[{
      id: 1, createdAt: '2026-01-01T00:00:00Z', action: 'profile_updated',
      changedFields: { bio: ['a', 'b'] }, oldValue: { bio: 'a' }, newValue: 'b',
    }]} />);
    expect(screen.getByText('profile updated')).toBeInTheDocument();
    expect(screen.getAllByText('bio').length).toBeGreaterThan(0);
  });
});
