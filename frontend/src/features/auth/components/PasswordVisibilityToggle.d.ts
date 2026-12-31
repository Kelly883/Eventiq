/// <reference types="react" />
import type { ReactElement } from 'react';

interface PasswordVisibilityToggleProps {
  onClick: () => void;
  visible: boolean;
  disabled?: boolean;
  dataTestId?: string;
  /** Field name for a distinct toggle label, e.g. "current password". */
  label?: string;
}

declare const PasswordVisibilityToggle: (props: PasswordVisibilityToggleProps) => ReactElement;
export default PasswordVisibilityToggle;
