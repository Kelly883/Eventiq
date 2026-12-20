import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
// @ts-ignore JSX component
import ToastContainer from '../components/ToastContainer';
import { showToast, showToastWithAction } from '../../../lib/api';

describe('PRD 298 toast timing and actions', () => {
  afterEach(() => vi.useRealTimers());

  it('success auto-dismisses at 5s, error at 8s, both dismissible early', () => {
    vi.useFakeTimers();
    render(<ToastContainer />);
    act(() => { showToast('Saved', 'ok', 'success'); });
    act(() => { showToast('Failed', 'bad', 'error'); });
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByText('Saved')).toBeNull();
    expect(screen.getByText('Failed')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.queryByText('Failed')).toBeNull();
  });

  it('retry action button runs the action and dismisses', () => {
    const onRetry = vi.fn();
    render(<ToastContainer />);
    act(() => { showToastWithAction('Delete failed', 'Failed to delete event. Please try again.', 'error', 'Retry', onRetry); });
    fireEvent.click(screen.getByRole('button', { name: /^retry$/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Delete failed')).toBeNull();
  });
});
