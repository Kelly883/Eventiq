import React, { useState } from 'react';

/**
 * Benefits text with truncation + Read more / Show less. Accepts a tier
 * (benefits_description) or explicit `benefits`/`description` text.
 * Empty benefits render nothing (never placeholder copy).
 */
const BenefitsDisplay = ({ tier, benefits, description, maxLength = 160, showExpand = true, loading = false, onClose }) => {
  const [expanded, setExpanded] = useState(false);
  if (loading) return <p className="benefits-display benefits-display--loading" aria-hidden="true">…</p>;
  const text = String(benefits ?? description ?? tier?.benefits_description ?? tier?.benefits ?? '').trim();
  if (!text) return null;
  const truncatable = showExpand && text.length > maxLength;
  const shown = truncatable && !expanded ? `${text.slice(0, maxLength).trimEnd()}…` : text;
  return (
    <div className="benefits-display">
      <p>{shown}</p>
      {truncatable && (
        <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
          {expanded ? 'Show less' : 'Read more'}
        </button>
      )}
      {expanded && onClose && (
        <button type="button" onClick={onClose} aria-label="Close benefits">Close</button>
      )}
    </div>
  );
};
export default BenefitsDisplay;
