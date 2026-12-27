import React from 'react';

/**
 * Inline SVG icons for admin chrome (sidebar, page headers, cards).
 * Replaces emoji glyphs, which render inconsistently across devices
 * and read as unfinished next to the attendee dashboard's SVG set.
 * `name` accepts either a semantic name ('users') or a legacy emoji
 * prop value ('👥') so existing AdminPageHeader callers keep working.
 */
const PATHS = {
  chart: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  users: (<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5M16 5.2a3.5 3.5 0 0 1 0 6.6M17.8 15.4c2 .7 3.3 2.2 3.8 4.6" /></>),
  ticket: (<><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z" /><path d="M13 5v2M13 11v2M13 17v2" /></>),
  calendar: (<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>),
  card: (<><rect x="2.5" y="5" width="19" height="14" rx="2" /><path d="M2.5 10h19M6 15h4" /></>),
  shield: (<><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3Z" /><path d="m9 12 2 2 4-4" /></>),
  check: (<><circle cx="12" cy="12" r="9" /><path d="m8.5 12.5 2.5 2.5 4.5-5" /></>),
  search: (<><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></>),
  box: (<><path d="M12 3 4 7v10l8 4 8-4V7l-8-4Z" /><path d="M4 7l8 4 8-4M12 11v10" /></>),
  trend: (<><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></>),
  clipboard: (<><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4a3 3 0 0 1 6 0M9 11h6M9 15h4" /></>),
  file: (<><path d="M6 2.5h8L19 7v14.5H6v-19Z" /><path d="M14 2.5V7h5M9 13h6M9 17h6" /></>),
  gear: (<><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></>),
  mail: (<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3.5 7 8.5 6 8.5-6" /></>),
  phone: (<><rect x="7" y="2.5" width="10" height="19" rx="2" /><path d="M11 18.5h2" /></>),
  money: (<><circle cx="12" cy="12" r="9" /><path d="M12 6v12M15.5 8.5c-.7-1-2-1.5-3.5-1.5-2 0-3.5 1.1-3.5 2.7 0 3.8 7 2 7 4.6 0 1.6-1.6 2.7-3.5 2.7-1.6 0-3-.6-3.7-1.7" /></>),
  bell: (<><path d="M18 16H6c1.2-1.6 2-3.4 2-6a4 4 0 0 1 8 0c0 2.6.8 4.4 2 6Z" /><path d="M10 20a2.2 2.2 0 0 0 4 0" /></>),
  lock: (<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  inbox: (<><path d="M3 13l3-8h12l3 8v6H3v-6Z" /><path d="M3 13h6l1.5 2h3L15 13h6" /></>),
};

const EMOJI_TO_NAME = {
  '📊': 'chart', '👥': 'users', '🎟️': 'ticket', '🎟': 'ticket', '📅': 'calendar',
  '💳': 'card', '🛡️': 'shield', '🛡': 'shield', '✅': 'check', '🕵️': 'search',
  '📦': 'box', '📈': 'trend', '📋': 'clipboard', '📄': 'file', '⚙️': 'gear',
  '⚙': 'gear', '✉️': 'mail', '✉': 'mail', '📱': 'phone', '💰': 'money',
  '🔔': 'bell', '🔒': 'lock', '📥': 'inbox', '🔍': 'search',
};

export const adminIconName = (icon) => (
  PATHS[icon] ? icon : (EMOJI_TO_NAME[icon] ?? null)
);

export const AdminIcon = ({ name, size = 20, className = '' }) => {
  const resolved = adminIconName(name);
  if (!resolved) return null;
  return (
    <svg
      aria-hidden="true"
      data-admin-icon={resolved}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {PATHS[resolved]}
    </svg>
  );
};

export default AdminIcon;
