import React from 'react';
import { Link, Outlet, useLocation, useParams } from 'react-router-dom';

const MyTicketsLayout = () => {
  const location = useLocation();
  const { ticketId } = useParams();

  const isListView = location.pathname === '/my-tickets';
  const isDetailView = location.pathname.includes('/my-tickets/') && ticketId;
  const isRefundRequestView = location.pathname.endsWith('/refund-request');
  const isRefundStatusView = location.pathname.endsWith('/refund-status');
  const isStatusView = location.pathname.endsWith('/status') && !isRefundStatusView;
  const isDeliveryView = location.pathname.endsWith('/delivery');

  const getPageTitle = () => {
    if (isRefundRequestView) return 'Request Refund';
    if (isRefundStatusView) return 'Refund Status';
    if (isDeliveryView) return 'Delivery status';
    if (isStatusView) return 'Ticket status';
    if (isDetailView) return 'Ticket details';
    return 'My Tickets';
  };

  const getBreadcrumbs = () => {
    const crumbs = [{ to: '/my-tickets', label: 'My Tickets' }];

    if (isDetailView || isStatusView || isDeliveryView || isRefundRequestView || isRefundStatusView) {
      if (isStatusView && !ticketId) {
        crumbs.push({ to: null, label: 'Status lookup' });
      } else {
        crumbs.push({
          to: `/my-tickets/${ticketId}`,
          label: `Ticket ${ticketId}`,
        });
        if (isRefundRequestView) {
          crumbs.push({ to: null, label: 'Request Refund' });
        } else if (isRefundStatusView) {
          crumbs.push({ to: null, label: 'Refund Status' });
        } else if (isStatusView) {
          crumbs.push({ to: null, label: 'Status' });
        } else if (isDeliveryView) {
          crumbs.push({ to: null, label: 'Delivery' });
        }
      }
    }

    return crumbs;
  };

  const breadcrumbs = getBreadcrumbs();

  return (
    <div className="min-w-0 p-3 sm:p-6 md:p-10">
      <div className="mx-auto w-full min-w-0 max-w-5xl">
        {/* Breadcrumbs */}
        {/* List view: hero already titles the page; a lone
            "My Tickets" breadcrumb duplicated it. */}
        {!isListView && (
        <nav className="mb-4 flex flex-wrap items-center gap-2 text-sm" aria-label="Breadcrumb">
          {breadcrumbs.map((crumb, index) => (
            <React.Fragment key={index}>
              {index > 0 && <span aria-hidden="true" className="text-slate-400">/</span>}
              {crumb.to ? (
                <Link
                  to={crumb.to}
                  className="inline-flex min-h-[44px] min-w-0 items-center break-all text-slate-500 hover:text-slate-700 transition-colors"
                >
                  {crumb.label}
                </Link>
              ) : (
                <span aria-current="page" className="inline-flex min-h-[44px] min-w-0 items-center break-all font-medium text-slate-900">{crumb.label}</span>
              )}
            </React.Fragment>
          ))}
        </nav>
        )}

        {/* Page Header (list view carries its own gradient hero) */}
        {!isListView && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">
            {getPageTitle()}
          </h1>
          {!isDetailView && (
            <Link
              to="/dashboard"
              className="inline-flex min-h-[44px] items-center px-3 py-1.5 rounded-lg text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
            >
              ← Dashboard
            </Link>
          )}
          {isDetailView && (
            <Link
              to="/my-tickets"
              className="inline-flex min-h-[44px] items-center px-3 py-1.5 rounded-lg text-sm font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
            >
              ← All tickets
            </Link>
          )}
        </div>
        )}

        {/* Quick Actions for Detail Views */}
        {isDetailView && !isStatusView && !isDeliveryView && (
          <div className="mb-6 flex flex-wrap gap-2">
            <Link
              to={`/my-tickets/${ticketId}/status`}
              className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors"
            >
              View status
            </Link>
            <Link
              to={`/my-tickets/${ticketId}/delivery`}
              className="inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors"
            >
              Delivery status
            </Link>
          </div>
        )}

        {/* Main Content */}
        <Outlet />
      </div>
    </div>
  );
};

export default MyTicketsLayout;
