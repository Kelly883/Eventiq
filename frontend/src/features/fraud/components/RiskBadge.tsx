import React from 'react';
import {
  FRAUD_RISK_BADGE_CLASSES,
  fraudRiskLabel,
  type FraudRiskLevel,
} from '../types/fraud';
import { formatRiskScore } from '../utils/fraudFormatters';

interface RiskBadgeProps {
  riskLevel: FraudRiskLevel | string | null | undefined;
  riskScore?: number | string | null;
}

const RiskBadge: React.FC<RiskBadgeProps> = ({ riskLevel, riskScore }) => {
  const classes =
    FRAUD_RISK_BADGE_CLASSES[riskLevel as FraudRiskLevel] ??
    'bg-slate-100 text-slate-700 border-slate-200';
  const label = fraudRiskLabel(riskLevel);
  const score = formatRiskScore(riskScore);

  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium border ${classes}`}
      aria-label={`Risk level: ${label}${score !== '—' ? `, score: ${score}` : ''}`}
    >
      {label}
      {score !== '—' && <span className="ml-1">({score})</span>}
    </span>
  );
};

export { RiskBadge };
