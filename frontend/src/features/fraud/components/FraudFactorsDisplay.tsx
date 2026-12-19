import React from 'react';
import type { FraudFactor } from '../types/fraud';

interface FraudFactorsDisplayProps {
  factors?: FraudFactor[] | null;
}

function factorText(factor: FraudFactor): { label: string; points?: number | null } {
  if (typeof factor === 'string') {
    return { label: factor.replace(/_/g, ' ') };
  }
  const label =
    factor.label ||
    (factor.code ? factor.code.replace(/_/g, ' ') : 'Unnamed factor');
  return { label, points: factor.points };
}

/**
 * Renders the alert's risk factors, which the backend may send as
 * plain strings or { code, label, points } objects.
 */
const FraudFactorsDisplay: React.FC<FraudFactorsDisplayProps> = ({ factors }) => {
  const list = Array.isArray(factors) ? factors : [];

  if (list.length === 0) {
    return (
      <p className="text-sm text-slate-500" aria-label="Fraud factors">
        No risk factors recorded.
      </p>
    );
  }

  return (
    <ul className="space-y-1.5 text-sm" aria-label="Fraud factors">
      {list.map((factor, index) => {
        const { label, points } = factorText(factor);
        return (
          <li key={index} className="flex items-start gap-2">
            <span aria-hidden="true" className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-amber-500" />
            <span className="text-slate-700">
              {label}
              {points !== null && points !== undefined && (
                <span className="ml-2 text-xs font-medium text-slate-500">
                  +{points} pts
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
};

export { FraudFactorsDisplay };
