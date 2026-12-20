import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import type { SharedOrganizer } from '../types/shared';
export interface OrganizerCardProps { organizer: SharedOrganizer; onClick?: () => void; loading?: boolean; }
const OrganizerCard = ({ organizer, onClick, loading = false }: OrganizerCardProps) => {
  const [imgError, setImgError] = useState(false);
  if (loading) return <div className="h-24 animate-pulse rounded-xl bg-slate-100" aria-busy="true" aria-label="Loading organizer" />;
  if (!organizer) return null;
  const avatarUrl = organizer.avatarUrl || organizer.avatar;
  const displayName = organizer.displayName || organizer.name || 'Unknown Organizer';
  const bio = organizer.bio ? (organizer.bio.length > 100 ? `${organizer.bio.slice(0, 100).trimEnd()}…` : organizer.bio) : '';
  const profilePath = organizer.publicUrl || (organizer.id != null && organizer.id !== '' ? `/o/${organizer.id}` : null);
  const initials = displayName.trim().charAt(0).toUpperCase() || '?';
  return (
    <article className="organizer-card flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4">
      {avatarUrl && !imgError ? (
        <img src={avatarUrl} alt="" loading="lazy" onError={() => setImgError(true)} className="h-12 w-12 shrink-0 rounded-full object-cover" />
      ) : (
        <span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-indigo-100 font-bold text-indigo-700">{initials}</span>
      )}
      <div className="min-w-0 flex-1">
        <h4 className="font-semibold text-slate-900" title={displayName}>
          {profilePath ? <Link to={profilePath} onClick={onClick} className="hover:text-indigo-700 hover:underline">{displayName}</Link> : displayName}
        </h4>
        {bio && <p className="mt-1 text-sm text-slate-600" title={organizer.bio || undefined}>{bio}</p>}
        {profilePath && (
          <Link to={profilePath} onClick={onClick} aria-label={`View ${displayName}'s profile`} className="mt-2 inline-block text-sm font-medium text-indigo-600 hover:underline">View Profile</Link>
        )}
      </div>
    </article>
  );
};
export default React.memo(OrganizerCard);
