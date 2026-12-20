import React from 'react';
import type { FraudFactor, FraudFactors } from '../types/fraud';

interface FraudFactorsDisplayProps {
  factors?: FraudFactor[] | FraudFactors | null;
  fraudFactors?: FraudFactor[] | FraudFactors | null;
  detectionMethod?: string | null;
}
const FLAG_LABELS: Record<string, string> = {
  duplicateTicketDetected: 'Duplicate ticket detected',
  velocityCheckFailed: 'Velocity check failed',
  paymentPatternSuspicious: 'Suspicious payment pattern',
  deviceFingerprintMismatch: 'Device fingerprint mismatch',
  geolocationAnomaly: 'Geolocation anomaly',
  cardTestingPattern: 'Card testing pattern',
  highRiskPaymentMethod: 'High-risk payment method',
};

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
const FraudFactorsDisplay: React.FC<FraudFactorsDisplayProps> = ({ factors, fraudFactors, detectionMethod }) => {
  const raw = factors ?? fraudFactors;
  const list: FraudFactor[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? Object.entries(raw).filter(([, v]) => v === true).map(([k]) => FLAG_LABELS[k] || k.replace(/([A-Z])/g, ' $1').toLowerCase())
      : [];

  if (list.length === 0) {
    return (
      <p className="text-sm text-slate-500" aria-label="Fraud factors">
        No risk factors recorded.
      </p>
    );
  }

  return (
    <>
    {detectionMethod && (
      <p className="mb-2 text-xs text-slate-500">Detection: {detectionMethod.replace(/_/g, ' ')}</p>
    )}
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
    </>
  );
};

export { FraudFactorsDisplay };
