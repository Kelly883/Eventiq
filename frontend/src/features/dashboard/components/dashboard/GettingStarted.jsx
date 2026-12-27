import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icon';

const GettingStarted = ({ steps = [], onDismiss }) => {
  const completedCount = steps.filter((s) => s.completed).length;
  const totalCount = steps.length;
  const progressPercent = totalCount > 0 ? (completedCount / totalCount) * 100 : 0;
  // Mobile: steps collapsed behind a toggle so the card does not dominate
  // the dashboard; desktop (sm+) always shows them.
  const [expanded, setExpanded] = useState(false);

  return (
    <section className="dashboard-section" aria-label="Getting started">
      <div className="onboarding-card">
        <div className="onboarding-header">
          <h2 className="section-heading">Getting Started</h2>
          {onDismiss && (
            <button
              type="button"
              className="onboarding-dismiss"
              onClick={onDismiss}
              aria-label="Dismiss getting started"
            >
              <Icon name="close" size={18} />
            </button>
          )}
        </div>
        <div className="onboarding-progress">
          <div className="onboarding-progress-bar">
            <div
              className="onboarding-progress-fill"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
          <span className="onboarding-progress-text">
            {completedCount} of {totalCount} completed
            </span>
        </div>
        <button type="button" className="onboarding-toggle" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Hide steps' : 'Show steps'}
        </button>
        <ul data-testid="getting-started-steps" className={`onboarding-steps ${expanded ? 'flex' : 'hidden'} sm:flex`}>
          {steps.map((step, index) => (
            <li
              key={index}
              className={`onboarding-step ${step.completed ? 'completed' : ''}`}
            >
              <span className="step-icon">
                {step.completed ? (
                  <Icon name="check-circle" size={20} />
                ) : (
                  <span className="step-dot" aria-hidden="true" />
                )}
              </span>
              <div className="step-content">
                <h3 className="step-title">
                  {step.to && !step.completed ? (
                    <Link
                      to={step.to}
                      className="inline-flex min-h-[44px] items-center font-semibold text-indigo-700 hover:underline"
                    >
                      {step.title}
                    </Link>
                  ) : step.title}
                </h3>
                <p className="step-description">{step.description}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
};

export default GettingStarted;
