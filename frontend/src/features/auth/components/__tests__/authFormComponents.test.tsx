import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi } from 'vitest';

// @ts-ignore JSX components
import { FormField, PasswordVisibilityToggle, PasswordStrengthMeter, SubmitButton, AuthCard } from '../index';

describe('auth form components (PRD step 163)', () => {
  it('FormField renders label, error and error border class', () => {
    render(<FormField label="Email" type="email" value="bad" onChange={() => {}} error="Invalid email" />);
    const input = screen.getByLabelText(/Email/);
    expect(input).toHaveClass('auth-field__input--error');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid email');
  });

  it('PasswordVisibilityToggle fires once per keyboard activation', async () => {
    const onClick = vi.fn();
    render(<PasswordVisibilityToggle visible={false} onClick={onClick} />);
    const btn = screen.getByRole('button', { name: 'Show password' });
    btn.focus();
    await userEvent.keyboard('{Enter}');
    expect(onClick).toHaveBeenCalledTimes(1);
    await userEvent.keyboard(' ');
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('PasswordStrengthMeter shows Weak/Medium/Strong and updates live', () => {
    const { rerender } = render(<PasswordStrengthMeter password="abc" />);
    expect(screen.getByText(/Weak/)).toBeInTheDocument();
    rerender(<PasswordStrengthMeter password="Abcdef" />);
    expect(screen.getByText(/Medium/)).toBeInTheDocument();
    rerender(<PasswordStrengthMeter password="Abcdef12" />);
    expect(screen.getByText(/Strong/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
  });

  it('SubmitButton shows spinner and disables while loading', () => {
    const { rerender } = render(<SubmitButton loading>Sign in</SubmitButton>);
    const btn = screen.getByTestId('submit-button');
    expect(btn).toBeDisabled();
    expect(btn.querySelector('.auth-submit__spinner')).not.toBeNull();
    rerender(<SubmitButton disabled>Sign in</SubmitButton>);
    expect(screen.getByTestId('submit-button')).toBeDisabled();
    rerender(<SubmitButton>Sign in</SubmitButton>);
    expect(screen.getByTestId('submit-button')).not.toBeDisabled();
  });

  it('AuthCard renders title, children and gradient variant', () => {
    render(<AuthCard title="Welcome back" gradient><p>form here</p></AuthCard>);
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.getByText('form here')).toBeInTheDocument();
    expect(screen.getByTestId('auth-card')).toHaveClass('auth-card--gradient');
  });

  it('toggle + password input integration shows and hides text', () => {
    const Harness = () => {
      const [visible, setVisible] = useState(false);
      const [value, setValue] = useState('secret123');
      return (
        <div>
          <input aria-label="Password" type={visible ? 'text' : 'password'} value={value}
            onChange={(e) => setValue(e.target.value)} />
          <PasswordVisibilityToggle visible={visible} onClick={() => setVisible((v) => !v)} />
        </div>
      );
    };
    render(<Harness />);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
  });
});
