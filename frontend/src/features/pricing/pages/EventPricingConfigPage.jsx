import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { showToast, showToastWithAction } from '../../../lib/api';
import Skeleton from '../../../components/Skeleton';
import { usePricingWindows } from '../hooks/usePricingWindows';
import { useUnsavedChangesBlocker } from '../../ticketing/hooks/useUnsavedChangesBlocker';
import CategoryCard from '../components/CategoryCard';
import TimelineVisualization from '../components/TimelineVisualization';
import PricingWindowForm from '../components/PricingWindowForm';
import { PRICING_WINDOW_DEFAULT_PRIORITY } from '../constants/pricing';
import {
  buildWindowPayload,
  mapPricingErrors,
  validateWindowForm,
  windowToForm,
} from '../utils';

// PRD 308: spec copy per failure kind; raw server text never leaks.
const pricingErrorMessage = (err, fallback = 'Something went wrong, please try again later.') => {
  const status = err?.response?.status ?? null;
  if (!err?.response) return 'Unable to connect. Please check your internet and try again.';
  if (status === 403) return "You don't have permission to modify this event.";
  if (status === 404) return 'Event or pricing window not found.';
  if (status === 409) return 'This window overlaps with an existing window for this tier.';
  if (status === 429) return 'Too many requests, please wait a moment and try again.';
  if (status >= 500) return 'Something went wrong, please try again later.';
  return fallback;
};

const EMPTY_FORM = {
  window_name: '',
  ticket_category_id: '',
  start_date_time: '',
  end_date_time: '',
  price: '',
  quantity_limit: '',
  priority: String(PRICING_WINDOW_DEFAULT_PRIORITY),
  is_active: true,
};

/**
 * Pricing configuration — /organizer/events/:eventId/pricing
 * The event comes from OrganizerEventLayout's outlet context (no duplicate
 * event fetch); this page only loads pricing windows. The preview is a
 * nested route (pricing/preview) rendered through <Outlet/> as a modal
 * over this page, so it deep-links, refreshes, and browser-back returns
 * here with form state intact.
 */
const EventPricingConfigPage = () => {
  const { eventId } = useParams();
  const navigate = useNavigate();
  const outletContext = useOutletContext() || {};
  const event = outletContext.event || null;
  const tiers = useMemo(() => {
    const t = event?.ticket_tiers || event?.ticketTiers || [];
    return Array.isArray(t) ? t : [];
  }, [event]);

  const {
    windows,
    total,
    loading,
    error: windowsError,
    refetch,
    createWindow,
    updateWindow,
    deleteWindow,
    restoreWindow,
  } = usePricingWindows(eventId);

  useEffect(() => {
    if (windowsError?.response?.status === 401) navigate('/login');
  }, [windowsError, navigate]);

  const lastSubmitRef = useRef(null);
  // formState: null | { mode: 'create' } | { mode: 'edit', window }
  const [formState, setFormState] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [busyWindowId, setBusyWindowId] = useState(null);
  const [formDirty, setFormDirty] = useState(false);

  // Guard unsaved form changes, but allow opening/closing the nested
  // preview route — the form stays mounted underneath the modal.
  const previewPath = `/organizer/events/${eventId}/pricing/preview`;
  const configPath = `/organizer/events/${eventId}/pricing`;
  useUnsavedChangesBlocker(formDirty && !saving, undefined, ({ nextLocation }) =>
    nextLocation.pathname !== previewPath && nextLocation.pathname !== configPath,
  );

  const openCreate = () => {
    setFieldErrors({});
    setFormState({ mode: 'create' });
  };

  const openCreateForTier = (tier) => {
    setFieldErrors({});
    setFormState({ mode: 'create', tierId: tier.id });
  };

  const openEdit = (win) => {
    setFieldErrors({});
    setFormState({ mode: 'edit', window: win });
  };

  const closeForm = useCallback(() => {
    setFormState(null);
    setFieldErrors({});
    setFormDirty(false);
  }, []);

  const handleSubmit = async (form) => {
    lastSubmitRef.current = form;
    const errors = validateWindowForm(form, {
      existingWindows: windows,
      editingId: formState.mode === 'edit' ? formState.window.id : null,
      eventEnd: event?.end_datetime || event?.endDatetime || null,
    });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      showToast('Validation failed', Object.values(errors)[0], 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = buildWindowPayload(form);
      if (formState.mode === 'edit') {
        await updateWindow(formState.window.id, payload);
        showToast('Pricing updated', 'Your changes are live in the preview.', 'success');
      } else {
        await createWindow(payload);
        showToast('Pricing updated', 'Window created — preview now shows updated pricing.', 'success');
      }
      closeForm();
    } catch (err) {
      if (err?.response?.status === 422) {
        const { fieldErrors: mapped, message } = mapPricingErrors(err);
        if (Object.keys(mapped).length > 0) setFieldErrors(mapped);
        showToast('Validation error', message || 'Please fix the highlighted fields.', 'error');
      } else if (!err?.response) {
        // PRD 308: network failure notifies with Retry; form stays open.
        showToastWithAction(
          formState.mode === 'edit' ? 'Update failed' : 'Create failed',
          pricingErrorMessage(err),
          'error',
          'Retry',
          () => { if (lastSubmitRef.current) handleSubmit(lastSubmitRef.current); },
        );
      } else {
        showToast(
          formState.mode === 'edit' ? 'Update failed' : 'Create failed',
          pricingErrorMessage(err, 'Could not save the pricing window. Please try again.'),
          'error',
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (win) => {
    setBusyWindowId(win.id);
    try {
      // Full-payload update so update-endpoint validation is satisfied.
      const payload = buildWindowPayload({ ...windowToForm(win), is_active: !win.is_active });
      await updateWindow(win.id, payload);
      showToast(
        win.is_active ? 'Window deactivated' : 'Window reactivated',
        win.is_active
          ? 'Buyers will no longer see this window price.'
          : 'This window can apply at checkout again.',
        'success',
      );
    } catch (err) {
      const { message } = err?.response?.status === 422 ? mapPricingErrors(err) : { message: null };
      showToast('Update failed', message || pricingErrorMessage(err, 'Could not update the pricing window.'), 'error');
    } finally {
      setBusyWindowId(null);
    }
  };

  const handleDelete = async (win) => {
    if (!window.confirm(`Delete pricing window "${win.window_name || win.id}"?`)) return;
    setBusyWindowId(win.id);
    try {
      await deleteWindow(win.id);
      showToast('Deleted', 'Pricing window deleted', 'success');
    } catch (err) {
      showToast('Delete failed', pricingErrorMessage(err, 'Could not delete the pricing window.'), 'error');
    } finally {
      setBusyWindowId(null);
    }
  };

  const handleRestore = async (win) => {
    setBusyWindowId(win.id);
    try {
      await restoreWindow(win.id);
      showToast('Restored', 'Pricing window restored', 'success');
    } catch (err) {
      showToast('Restore failed', pricingErrorMessage(err, 'Could not restore the pricing window.'), 'error');
    } finally {
      setBusyWindowId(null);
    }
  };

  return (
    <div>
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-6">
        <div>
          <h2 className="text-2xl font-bold text-[#333333] tracking-tight">Pricing Configuration</h2>
          <p className="mt-1 text-sm text-[#999999]">
            {event?.title ? (
              <>Windows, early-bird &amp; rules for <span className="font-semibold text-[#333333]">{event.title}</span></>
            ) : (
              <>Event ID: {eventId} • Windows, early-bird &amp; rules</>
            )}
          </p>
        </div>
        <Link
          to={previewPath}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545] shadow-sm"
        >
          👁️ Preview
        </Link>
      </div>

      <div className="bg-white rounded-xl border border-[#E3E4E6] p-4 sm:p-8 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <h3 className="text-lg font-semibold text-[#333333]">Pricing windows</h3>
            <p className="mt-1 text-sm text-[#999999]">
              Schedule price changes per tier. An active window inside its dates wins over the
              early-bird and base prices at checkout.
            </p>
          </div>
          <Link
            to={previewPath}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#FF6B6B] text-[#FF6B6B] text-sm font-medium hover:bg-[#FF6B6B] hover:text-white transition-colors"
          >
            👁️ Preview
          </Link>
        </div>

        <div className="mt-6 space-y-4">
          {loading ? (
            <div className="space-y-4" aria-label="Loading pricing windows">
              <Skeleton variant="table" count={3} />
            </div>
          ) : windowsError ? (
            <div className="rounded-lg border border-[#FF6B6B]/30 bg-[#FF6B6B]/5 p-6 text-center" role="alert">
              <h4 className="text-sm font-semibold text-[#333333]">
                {windowsError?.response?.status === 403
                  ? 'Access Denied'
                  : windowsError?.response?.status === 404
                    ? 'Event not found'
                    : windowsError?.response?.status === 429
                      ? 'Too many requests, please wait a moment and try again.'
                      : 'Could not load pricing windows'}
              </h4>
              <p className="mt-1 text-xs text-[#999999] max-w-md mx-auto">
                {windowsError?.response?.status === 403
                  ? 'You do not own this event, so you cannot manage its pricing.'
                  : windowsError?.response?.status === 404
                    ? 'This event may have been deleted or the link is invalid.'
                    : windowsError?.response?.status === 429
                      ? 'Please wait a moment before retrying.'
                      : 'Something went wrong. Please try again later. Your existing windows are not affected.'}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                <Link
                  to="/organizer/events"
                  className="inline-flex px-4 py-2 rounded-lg bg-[#FF6B6B] text-white text-sm font-semibold hover:bg-[#D94545]"
                >
                  ← Back to Events
                </Link>
                {![403, 404].includes(windowsError?.response?.status) && (
                  <button
                    type="button"
                    onClick={refetch}
                    className="inline-flex px-4 py-2 rounded-lg border border-[#D1D2D4] bg-white text-sm font-medium"
                  >
                    Retry
                  </button>
                )}
              </div>
            </div>
          ) : windows.length > 0 ? (
            <>
              <p className="text-xs text-[#999999]">
                Showing {windows.length} of {total} pricing window{total === 1 ? '' : 's'}
              </p>
              <TimelineVisualization
                windows={windows}
                eventDate={event?.start_datetime || event?.startDate}
              />
              <div className="space-y-3">
                {[...tiers, ...[...new Map(windows.filter((w) => !tiers.some((t) => String(t.id) === String(w.ticket_category_id))).map((w) => [String(w.ticket_category_id), { id: w.ticket_category_id, name: w.ticket_category?.name || w.tier?.name, price: w.price }])).values()]].map((tier) => (
                  <CategoryCard
                    key={tier.id}
                    category={tier}
                    windows={windows}
                    busyWindowId={busyWindowId}
                    onAddWindow={tiers.length ? openCreateForTier : undefined}
                    onEditWindow={openEdit}
                    onToggleActive={handleToggleActive}
                    onDeleteWindow={handleDelete}
                    onRestoreWindow={handleRestore}
                  />
                ))}
              </div>
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-[#D1D2D4] bg-[#F7F8FA] p-6 text-center">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white border border-[#E3E4E6]">💰</div>
              <h4 className="text-sm font-semibold text-[#333333]">No pricing windows yet</h4>
              <p className="mt-1 text-xs text-[#999999] max-w-md mx-auto">
                Create windows to schedule price changes. Preview shows how buyers will see prices.
              </p>
            </div>
          )}

          {tiers.length === 0 && !loading && !windowsError && (
            <p className="text-xs text-[#999999]">
              This event has no ticket tiers yet —{' '}
              <Link to={`/organizer/events/${eventId}/ticketing`} className="font-medium text-[#FF6B6B] hover:text-[#D94545]">
                create a tier first
              </Link>{' '}
              before adding pricing windows.
            </p>
          )}

          {!formState ? (
            <button
              type="button"
              onClick={openCreate}
              disabled={tiers.length === 0}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-lg border-2 border-dashed border-[#FF6B6B]/30 bg-white text-sm font-semibold text-[#FF6B6B] hover:bg-[#FF6B6B] hover:text-white hover:border-[#FF6B6B] transition-colors disabled:opacity-50 disabled:hover:bg-white disabled:hover:text-[#FF6B6B]"
            >
              + Add Pricing Window
            </button>
          ) : (
            <PricingWindowForm
              key={formState.mode === 'edit' ? `edit-${formState.window.id}` : `create-${formState.tierId ?? 'any'}`}
              initial={formState.mode === 'edit' ? windowToForm(formState.window) : { ...EMPTY_FORM, ticket_category_id: formState.tierId != null ? String(formState.tierId) : '' }}
              tiers={tiers}
              fieldErrors={fieldErrors}
              saving={saving}
              submitLabel={formState.mode === 'edit' ? 'Save Changes' : 'Create Window'}
              onSubmit={handleSubmit}
              onCancel={closeForm}
              onDirtyChange={setFormDirty}
            />
          )}
        </div>

        <div className="mt-6 flex flex-wrap justify-between items-center gap-2 pt-6 border-t border-[#E3E4E6]">
          <p className="text-xs text-[#B3B3B3] min-w-0 break-all">Deep link: /organizer/events/{eventId}/pricing</p>
          <Link to={previewPath} className="text-sm font-medium text-[#FF6B6B] hover:text-[#D94545]">
            Preview →
          </Link>
        </div>
      </div>

      {/* Nested preview route (pricing/preview) renders as a modal over this page. */}
      <Outlet context={outletContext} />
    </div>
  );
};

export default EventPricingConfigPage;
