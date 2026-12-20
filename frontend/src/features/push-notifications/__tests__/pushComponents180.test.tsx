import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import NotificationToggle from '../components/NotificationToggle';
import TemplateEditor from '../components/TemplateEditor';

describe('PRD 180 push components', () => {
  it('NotificationToggle toggles, disabled, loading skeleton', () => {
    const onChange = vi.fn();
    const { rerender } = render(<NotificationToggle label="Ticket updates" checked onChange={onChange} />);
    const sw = screen.getByRole('switch', { name: 'Ticket updates' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(false);
    rerender(<NotificationToggle label="Ticket updates" checked onChange={onChange} disabled />);
    expect(screen.getByRole('switch')).toBeDisabled();
    rerender(<NotificationToggle label="Ticket updates" checked onChange={onChange} loading />);
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('TemplateEditor counters enforce 65/178, variables sidebar + JSON, save/cancel', () => {
    const onSave = vi.fn(); const onCancel = vi.fn();
    render(<TemplateEditor template={null} onSave={onSave} onCancel={onCancel} />);
    fireEvent.change(screen.getByLabelText('Template Name'), { target: { value: 'Promo' } });
    const title = screen.getByLabelText('Title') as HTMLInputElement;
    fireEvent.change(title, { target: { value: 'x'.repeat(70) } });
    expect(title.value).toHaveLength(65);
    expect(screen.getByText('65/65')).toBeInTheDocument();
    const body = screen.getByLabelText('Body') as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: 'y'.repeat(200) } });
    expect(body.value).toHaveLength(178);
    expect(screen.getByText('178/178')).toBeInTheDocument();
    expect(screen.getByLabelText('Template variables')).toHaveTextContent('{}');
    fireEvent.click(screen.getByRole('button', { name: 'Create Template' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Promo', type: 'order_confirmation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('TemplateEditor validation, loading disables + spinner text, error inline, variable insert', () => {
    const onSave = vi.fn();
    const { rerender } = render(<TemplateEditor template={{ name: '', type: 'custom', title: 'Hi ', body: '', variables: { a: 1 } }}
      onSave={onSave} onCancel={vi.fn()} error="Server rejected" />);
    expect(screen.getByRole('alert')).toHaveTextContent('Server rejected');
    expect(screen.getByLabelText('Template variables')).toHaveTextContent('"a": 1');
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(screen.getByText('Template name is required')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    const body = screen.getByLabelText('Body') as HTMLTextAreaElement;
    fireEvent.focus(body);
    fireEvent.click(screen.getByRole('button', { name: 'Insert variable {{user.name}}' }));
    expect(body.value).toContain('{{user.name}}');
    rerender(<TemplateEditor template={{ name: 'A', type: 'custom', title: 'T', body: 'B' }} onSave={onSave} onCancel={vi.fn()} loading />);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByLabelText('Template Name')).toBeDisabled();
  });
});
