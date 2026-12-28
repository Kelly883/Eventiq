import React from 'react';
import { Link } from 'react-router-dom';

const linkClass = 'inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline underline-offset-4 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 rounded';

const RefundPolicyPage = () => {
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4 sm:p-6 md:p-10 bg-slate-50">
      <div className="max-w-3xl w-full min-w-0 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm sm:p-8">
        <h1 className="text-3xl font-bold text-slate-900 mb-6">Refund Policy</h1>
        <div className="space-y-4 text-slate-600">
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Event Cancellations</h2>
            <p>If an organizer cancels an event, ticket holders are refunded to their original payment method. How long the money takes to appear depends on your bank or payment provider.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">No-Shows &amp; Changes</h2>
            <p>Refunds are not available for no-shows or changes in personal circumstances. Please check event details carefully before purchasing.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Disputed Charges</h2>
            <p>If you believe a charge is incorrect, contact support with your order reference so it can be looked into.</p>
            <span className="flex flex-wrap gap-x-5">
              <Link to="/contact" className={linkClass}>Contact support</Link>
              <Link to="/help" className={linkClass}>Help Center</Link>
            </span>
          </section>
        </div>
      </div>
    </div>
  );
};

export default RefundPolicyPage;
