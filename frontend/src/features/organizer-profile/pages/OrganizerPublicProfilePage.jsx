import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { OrganizerProfileView } from '../components';
import { useAuthContext } from '../../auth/context/AuthContext';

const OrganizerPublicProfilePage = () => {
  const { organizerId } = useParams();
  const { organizerId: ownOrganizerId } = useAuthContext();
  // PRD 250: the profile owner sees Edit Profile on their own public
  // page. Organizer ids are bigints; compare as strings so a numeric
  // session id matches the string route param.
  const isOwnProfile =
    ownOrganizerId != null && String(ownOrganizerId) === String(organizerId);

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 md:p-10">
      <div className="mx-auto max-w-3xl">
        <Link to="/events" className="mb-4 inline-flex min-h-[44px] items-center text-sm font-semibold text-indigo-600 hover:text-indigo-800 transition-colors">
          ← Browse events
        </Link>
        <OrganizerProfileView
          organizerId={organizerId}
          actions={
            <div className="flex flex-wrap items-center justify-center gap-3">
              {isOwnProfile && (
                <Link
                  to="/organizer/profile/edit"
                  className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
                >
                  Edit profile
                </Link>
              )}
              <Link
                to="/events"
                className="inline-flex min-h-[44px] items-center px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors"
              >
                Browse events
              </Link>
            </div>
          }
        />
      </div>
    </div>
  );
};

export default OrganizerPublicProfilePage;
