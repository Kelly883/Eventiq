import React, { useId } from 'react';

// Standard color-vision-deficiency simulation matrices (feColorMatrix).
const MATRICES = {
  protanopia: '0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0',
  deuteranopia: '0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0',
  tritanopia: '0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0',
};

/** Applies a color-blindness simulation filter to its children. */
export default function ColorBlindnessSimulator({ mode = 'none', children }) {
  const rawId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const filterId = `cb-${rawId}`;
  if (!MATRICES[mode]) return <>{children}</>;
  return (
    <>
      <svg aria-hidden="true" focusable="false" style={{ position: 'absolute', width: 0, height: 0 }}>
        <defs>
          <filter id={filterId}>
            <feColorMatrix type="matrix" values={MATRICES[mode]} />
          </filter>
        </defs>
      </svg>
      <div data-color-blindness-mode={mode} style={{ filter: `url(#${filterId})` }}>
        {children}
      </div>
    </>
  );
}
