import React from 'react';
import { useAuthContext } from '../../auth/context/AuthContext';
import { ApprovalsInbox } from '../../roles/components/ApprovalsInbox';
import '../../../styles/shared-pages.css';
import { AdminPageHeader } from '../components/common/AdminPageHeader';

/**
 * Maker-checker inbox: role grants and access requests that need a
 * second admin's decision before they take effect.
 */
const AdminApprovalsPage = () => {
  const { user } = useAuthContext();
  return (
    <div className="spa-page">
      <div className="spa-container" style={{ maxWidth: '1024px' }}>
        <AdminPageHeader
          icon="✅"
          title="Pending Approvals"
          subtitle="Requests that need a second admin to approve before they take effect. You cannot approve a request you made yourself."
        />
        <ApprovalsInbox currentUserId={user?.id} />
      </div>
    </div>
  );
};

export default AdminApprovalsPage;
