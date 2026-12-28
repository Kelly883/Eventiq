import React from 'react';
import { Link } from 'react-router-dom';

const linkClass = 'inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline underline-offset-4 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 rounded';

const TermsPage = () => {
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4 sm:p-6 md:p-10 bg-slate-50">
      <div className="max-w-3xl w-full min-w-0 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm sm:p-8">
        <h1 className="text-3xl font-bold text-slate-900 mb-6">Terms of Service</h1>
        <div className="space-y-4 text-slate-600">
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Acceptance of Terms</h2>
            <p>By using EventIQ, you agree to these terms. If you do not agree, please do not use our platform.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">User Accounts</h2>
            <p>You are responsible for maintaining the confidentiality of your account and for all activities under your account.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Event Listings</h2>
            <p>Organizers must provide accurate event information. EventIQ reserves the right to remove listings that violate our policies.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Limitation of Liability</h2>
            <p>EventIQ is not liable for cancellations, changes, or issues arising from third-party events. Our liability is limited to the amount paid for tickets.</p>
          </section>
          <nav aria-label="Terms links" className="flex flex-wrap gap-x-5">
            <Link to="/refund-policy" className={linkClass}>Refund Policy</Link>
            <Link to="/contact" className={linkClass}>Contact us</Link>
          </nav>
        </div>
      </div>
    </div>
  );
};

export default TermsPage;
