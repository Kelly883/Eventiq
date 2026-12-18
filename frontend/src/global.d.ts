declare module 'react-hot-toast' {
  import React from 'react';
  
  export interface ToastOptions {
    duration?: number;
    position?: string;
    style?: React.CSSProperties;
    className?: string;
  }
  
  interface Toast {
    (message: string, options?: ToastOptions): string;
    success: (message: string, options?: ToastOptions) => string;
    error: (message: string, options?: ToastOptions) => string;
    loading: (message: string, options?: ToastOptions) => string;
    dismiss: (id?: string) => void;
    promise: <T>(promise: Promise<T>, messages: { loading: string; success: string; error: string }) => Promise<T>;
    Toaster: React.FC<{ position?: string; toastOptions?: ToastOptions }>;
  }
  
  const toast: Toast;
  
  export { toast as success, toast as error, toast as loading, toast as dismiss, toast as promise, toast as Toaster };
  export default toast;
}
declare module 'jest-axe' {
  interface AxeViolation {
    id: string;
    impact?: string | null;
    description: string;
    help: string;
    nodes: unknown[];
  }
  interface AxeResults {
    violations: AxeViolation[];
    passes: unknown[];
    incomplete: unknown[];
    inapplicable: unknown[];
  }
  export function axe(container: Element, options?: Record<string, unknown>): Promise<AxeResults>;
  export const toHaveNoViolations: {
    toHaveNoViolations: (received: AxeResults) => { pass: boolean; message: () => string };
  };
}

