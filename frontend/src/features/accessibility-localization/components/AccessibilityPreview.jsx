import React from 'react';
import ColorBlindnessSimulator from './ColorBlindnessSimulator';

/** Live preview of text under the current accessibility settings. */
export default function AccessibilityPreview({
  fontSize = 16,
  lineHeight = 1.5,
  letterSpacing = 0,
  wordSpacing = 0,
  highContrast = false,
  colorBlindnessMode = 'none',
  motionReduced = false,
}) {
  return (
    <section aria-label="Accessibility preview" className="rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
      <h3 className="text-base font-semibold text-slate-900">Preview</h3>
      <ColorBlindnessSimulator mode={colorBlindnessMode}>
        <div
          data-testid="accessibility-preview-body"
          className={motionReduced ? 'transition-none' : 'transition-all'}
          style={{
            fontSize: `${fontSize}px`,
            lineHeight,
            letterSpacing: `${letterSpacing}em`,
            wordSpacing: `${wordSpacing}em`,
            backgroundColor: highContrast ? '#000000' : '#ffffff',
            color: highContrast ? '#ffffff' : '#1e293b',
            padding: '1rem',
            borderRadius: '0.5rem',
            marginTop: '0.75rem',
          }}
        >
          <p style={{ fontWeight: 700, fontSize: '1.25em' }}>Eventiq heading</p>
          <p>
            Lorem ipsum dolor sit amet, consectetur adipiscing elit. This paragraph
            shows how body text reads with your current settings applied.
          </p>
          <ul style={{ listStyle: 'disc', paddingLeft: '1.25em' }}>
            <li>First list item</li>
            <li>Second list item</li>
          </ul>
          <div aria-hidden="true" style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            {['#dc2626', '#16a34a', '#2563eb', '#eab308'].map((c) => (
              <span key={c} style={{ width: 24, height: 24, borderRadius: 4, backgroundColor: c, display: 'inline-block' }} />
            ))}
          </div>
        </div>
      </ColorBlindnessSimulator>
    </section>
  );
}
