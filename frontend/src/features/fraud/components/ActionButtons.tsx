import React from 'react';
import { FRAUD_ACTION_DESCRIPTIONS, FRAUD_ACTION_LABELS, isTerminalFraudStatus, type FraudReviewAction } from '../types/fraud';

const CLASSES: Record<string, string> = {
  approve: 'bg-green-600 text-white hover:bg-green-700 focus:ring-green-300',
  reject: 'bg-red-600 text-white hover:bg-red-700 focus:ring-red-300',
  dismiss: 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 focus:ring-slate-300',
  escalate: 'bg-purple-600 text-white hover:bg-purple-700 focus:ring-purple-300',
};

export interface ActionButtonsProps {
  status?: string | null;
  actions?: FraudReviewAction[];
  onApprove?: () => void;
  onReject?: () => void;
  onAction?: (action: FraudReviewAction) => void;
  isLoading?: boolean;
  submittingAction?: FraudReviewAction | null;
  disabled?: boolean;
}

/** Review action buttons; disabled when terminal/loading. */
export function ActionButtons({ status, actions, onApprove, onReject, onAction, isLoading = false, submittingAction, disabled = false }: ActionButtonsProps) {
  const list = actions ?? (['approve', 'reject'] as FraudReviewAction[]);
  const blocked = disabled || isLoading || (status ? isTerminalFraudStatus(status) : false);
  const fire = (action: FraudReviewAction) => {
    if (onAction) onAction(action);
    else if (action === 'approve') onApprove?.();
    else if (action === 'reject') onReject?.();
  };
  return (
    <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2" aria-label="Review actions">
      {list.map((action) => (
        <button key={action} type="button" onClick={() => fire(action)} disabled={blocked}
          aria-label={FRAUD_ACTION_LABELS[action]}
          className={`min-h-[44px] inline-flex items-center justify-center min-w-0 break-words rounded-lg px-3 py-2 sm:px-4 text-sm font-medium transition-colors focus:outline-none focus:ring-2 disabled:pointer-events-none disabled:opacity-50 ${CLASSES[action]}`}>
          <span className="block">{submittingAction === action ? `${FRAUD_ACTION_LABELS[action]}…` : FRAUD_ACTION_LABELS[action]}</span>
          <span className="block text-xs font-normal opacity-80">{FRAUD_ACTION_DESCRIPTIONS[action]}</span>
        </button>
      ))}
    </div>
  );
}
export default ActionButtons;
