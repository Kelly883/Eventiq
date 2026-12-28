import React from 'react';
import { Link } from 'react-router-dom';

const linkClass = 'inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline underline-offset-4 hover:text-indigo-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 rounded';

const AboutPage = () => {
  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4 sm:p-6 md:p-10 bg-slate-50">
      <div className="max-w-3xl w-full min-w-0 bg-white rounded-2xl border border-slate-200 p-5 shadow-sm sm:p-8">
        <h1 className="text-3xl font-bold text-slate-900 mb-6">About EventIQ</h1>
        <div className="space-y-4 text-slate-600">
          <p>EventIQ is an event ticketing platform for discovering events, buying tickets, and checking in at the door. Organizers can list events and manage their ticket sales in one place.</p>
          <p>Availability and event details come from each organizer, so always check the event page before you buy.</p>
          <nav aria-label="About EventIQ links" className="flex flex-wrap gap-x-5">
            <Link to="/events" className={linkClass}>Browse events</Link>
            <Link to="/help" className={linkClass}>Help Center</Link>
            <Link to="/contact" className={linkClass}>Contact us</Link>
          </nav>
        </div>
      </div>
    </div>
  );
};

export default AboutPage;
