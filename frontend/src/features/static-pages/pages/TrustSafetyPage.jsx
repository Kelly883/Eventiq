import React from 'react';
import { Link } from 'react-router-dom';

const linkClass = 'inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline underline-offset-4 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 rounded';

const TrustSafetyPage = () => {
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4 sm:p-6 md:p-10 bg-slate-50">
      <div className="max-w-3xl w-full min-w-0 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm sm:p-8">
        <h1 className="text-3xl font-bold text-slate-900 mb-6">Trust &amp; Safety</h1>
        <div className="space-y-6 text-slate-600">
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Ticket Entry</h2>
            <p>Each ticket carries a QR code that is checked at entry. Keep your ticket private — anyone holding the code may be able to use it first.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Payments</h2>
            <p>Payments are processed by the payment provider shown at checkout (such as Paystack or Flutterwave), not entered into EventIQ pages directly.</p>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">If an Event Is Cancelled</h2>
            <p>Cancelled events are refunded under the refund policy. For other problems with an order, contact support with your order reference.</p>
            <span className="flex flex-wrap gap-x-5">
              <Link to="/refund-policy" className={linkClass}>Refund Policy</Link>
              <Link to="/contact" className={linkClass}>Contact support</Link>
            </span>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Organizers</h2>
            <p>Event details come from organizers. Check the event page carefully before buying, and report a listing that looks wrong to support.</p>
            <Link to="/help" className={linkClass}>Help Center</Link>
          </section>
        </div>
      </div>
    </div>
  );
};

export default TrustSafetyPage;
