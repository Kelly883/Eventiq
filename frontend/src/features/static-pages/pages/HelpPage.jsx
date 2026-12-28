import React from 'react';
import { Link } from 'react-router-dom';

const linkClass = 'inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline underline-offset-4 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 rounded';

const HelpPage = () => {
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4 sm:p-6 md:p-10 bg-slate-50">
      <div className="max-w-3xl w-full min-w-0 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm sm:p-8">
        <h1 className="text-3xl font-bold text-slate-900 mb-6">Help Center</h1>
        <div className="space-y-6 text-slate-600">
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Buying Tickets</h2>
            <p>Search events, choose a ticket tier, and complete checkout with the payment options shown for that event.</p>
            <Link to="/events" className={linkClass}>Browse events</Link>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Managing Tickets</h2>
            <p>Your purchased tickets live in My Tickets, where you can view the QR code used for entry.</p>
            <Link to="/my-tickets" className={linkClass}>Go to My Tickets</Link>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Event Organizers</h2>
            <p>Create an organizer account to list events, set up ticket tiers, and manage check-in.</p>
            <Link to="/dashboard/become-organizer" className={linkClass}>Become an organizer</Link>
          </section>
          <section>
            <h2 className="text-xl font-semibold text-slate-900 mb-2">Refunds &amp; Cancellations</h2>
            <p>What happens if an event is cancelled, and how to ask about a charge.</p>
            <span className="flex flex-wrap gap-x-5">
              <Link to="/refund-policy" className={linkClass}>Refund Policy</Link>
              <Link to="/contact" className={linkClass}>Contact support</Link>
            </span>
          </section>
        </div>
      </div>
    </div>
  );
};

export default HelpPage;
