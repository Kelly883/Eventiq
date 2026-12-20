import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';
// @ts-expect-error jsx component without types
import EventForm from '../EventForm.jsx';
// @ts-expect-error jsx component without types
import TicketTierForm, { validateTicketTier } from '../TicketTierForm.jsx';
// @ts-expect-error jsx component without types
import BannerUpload from '../BannerUpload.jsx';
// @ts-expect-error jsx component without types
import DeleteConfirmationModal from '../DeleteConfirmationModal.jsx';
// @ts-expect-error jsx component without types
import RichTextEditor, { sanitizeEditorHtml } from '../RichTextEditor.jsx';

describe('step166 EventForm', () => {
  it('renders Details/Venue/Tickets/Media, sticky footer, submits draft intent', () => {
    const onSubmit = vi.fn();
    render(<EventForm onSubmit={onSubmit} />);
    for (const heading of ['Details', 'Venue', 'Tickets', 'Media']) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    }
    fireEvent.change(screen.getByLabelText(/Event title/), { target: { value: 'Gala' } });
    fireEvent.click(screen.getByRole('button', { name: /Save as Draft/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][1].status).toBe('draft');
    expect(onSubmit.mock.calls[0][1].form.title).toBe('Gala');
  });

  it('edit mode prefills initialData and shows Save Changes; saving disables form', () => {
    render(
      <EventForm
        isEditMode
        saving
        initialData={{ title: 'Existing', venue_name: 'Hall', start_datetime: '2026-12-01T19:00:00Z', ticket_tiers: [{ id: 1, name: 'VIP', price: 100, quantity: 10 }] }}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/Event title/)).toHaveValue('Existing');
    expect(screen.getByLabelText(/Venue name/)).toHaveValue('Hall');
    expect(screen.getByLabelText(/Tier name/)).toHaveValue('VIP');
    expect(screen.getByRole('button', { name: /Saving/ })).toBeDisabled();
  });
});

describe('step166 TicketTierForm', () => {
  it('list mode adds/removes tiers and emits changes', () => {
    const onChange = vi.fn();
    render(<TicketTierForm tiers={[{ name: 'Regular', price: '100', quantity: '10' }]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Add Tier/ }));
    expect(screen.getAllByLabelText(/Tier name/)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /Remove tier 2/ }));
    expect(screen.getAllByLabelText(/Tier name/)).toHaveLength(1);
    expect(onChange).toHaveBeenCalled();
  });

  it('re-syncs when edit tiers load asynchronously', () => {
    const { rerender } = render(<TicketTierForm tiers={[]} onChange={vi.fn()} />);
    rerender(<TicketTierForm tiers={[{ id: 9, name: 'Loaded', price: 50, quantity: 5 }]} onChange={vi.fn()} />);
    expect(screen.getByLabelText(/Tier name/)).toHaveValue('Loaded');
  });

  it('validateTicketTier rejects free tier, bad dates, early bird >= price', () => {
    const errors = validateTicketTier({
      name: '', price: '0', quantity: '0',
      sales_start_date: '2026-12-02T10:00', sales_end_date: '2026-12-01T10:00',
      early_bird_price: '10', max_per_customer: '0',
    });
    expect(errors.name).toBeTruthy();
    expect(errors.price).toMatch(/free tiers/);
    expect(errors.quantity).toBeTruthy();
    expect(errors.sales_end_date).toBeTruthy();
    expect(errors.max_per_customer).toBeTruthy();
  });
});

describe('step166 BannerUpload / DeleteConfirmationModal / RichTextEditor', () => {
  it('banner rejects wrong type and oversize, accepts image', () => {
    const onChange = vi.fn();
    render(<BannerUpload onChange={onChange} />);
    const input = screen.getByLabelText(/Upload banner image/);
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Invalid file type/);
    const big = new File(['x'], 'a.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [big] } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Maximum size is 5MB/);
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByAltText('Banner preview')).toBeInTheDocument();
  });

  it('delete modal: eventTitle message, Escape cancels, loading blocks dismissal', () => {
    const onCancel = vi.fn(); const onConfirm = vi.fn();
    const { rerender } = render(
      <DeleteConfirmationModal isOpen eventTitle="Gala" onCancel={onCancel} onConfirm={onConfirm} />,
    );
    expect(screen.getByText(/delete "Gala".*cannot be undone/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    rerender(<DeleteConfirmationModal isOpen eventTitle="Gala" isLoading onCancel={onCancel} onConfirm={onConfirm} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Deleting/ })).toBeDisabled();
  });

  it('rich text: live count, numbered/link tools, sanitizes scripts', () => {
    expect(sanitizeEditorHtml('<p onclick="x()">hi</p><script>alert(1)</script>')).toBe('<p>hi</p>');
    const onChange = vi.fn();
    render(<RichTextEditor id="desc" value="<p>Hello</p>" onChange={onChange} maxLength={5000} />);
    expect(screen.getByText('5/5000 characters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Numbered list' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add link' })).toBeInTheDocument();
    const editor = screen.getByRole('textbox');
    editor.innerHTML = '<p>Hello world</p>';
    fireEvent.input(editor);
    expect(onChange).toHaveBeenCalledWith('<p>Hello world</p>');
    expect(screen.getByText('11/5000 characters')).toBeInTheDocument();
  });
});
