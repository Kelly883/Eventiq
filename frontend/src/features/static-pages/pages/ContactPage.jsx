import React from 'react';
import { Link } from 'react-router-dom';

const linkClass = 'inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline underline-offset-4 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 rounded';

const ContactPage = () => {
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4 sm:p-6 md:p-10 bg-slate-50">
      <div className="max-w-3xl w-full min-w-0 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm sm:p-8">
        <h1 className="text-3xl font-bold text-slate-900 mb-6">Contact Us</h1>
        <div className="space-y-4 text-slate-600">
          <p>Questions about an event, a ticket, or your account? Email the support team and include your order reference if you have one.</p>
          <p className="break-all">
            <strong className="text-slate-900">Email:</strong>{' '}
            <a href="mailto:support@eventiq.com" className={linkClass}>support@eventiq.com</a>
          </p>
          <p>For common questions first, see the <Link to="/help" className={linkClass}>Help Center</Link> or the <Link to="/refund-policy" className={linkClass}>Refund Policy</Link>.</p>
        </div>
      </div>
    </div>
  );
};

export default ContactPage;
