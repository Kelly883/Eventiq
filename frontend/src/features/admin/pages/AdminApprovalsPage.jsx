import React from 'react';
import { useAuthContext } from '../../auth/context/AuthContext';
import { ApprovalsInbox } from '../../roles/components/ApprovalsInbox';
import '../../../styles/shared-pages.css';

/**
 * Maker-checker inbox: role grants and access requests that need a
 * second admin's decision before they take effect.
 */
const AdminApprovalsPage = () => {
  const { user } = useAuthContext();
  return (
    <div className="spa-page">
      <div className="spa-container" style={{ maxWidth: '1024px' }}>
        <div className="spa-page__header">
          <h1 className="spa-page__title">Pending Approvals</h1>
          <p className="spa-page__subtitle">
            Requests that need a second admin to approve before they take effect. You cannot
            approve a request you made yourself.
          </p>
        </div>
        <ApprovalsInbox currentUserId={user?.id} />
      </div>
    </div>
  );
};

export default AdminApprovalsPage;
