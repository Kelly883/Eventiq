import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useSearchParams } from 'react-router-dom';
import { showToast, showToastWithAction } from '../../../lib/api';
import { usePaymentMethodsStore } from '../store/paymentStores';
import PaymentPageHeader from '../components/PaymentPageHeader';
import PaymentMethodCard from '../components/PaymentMethodCard';
import PaymentMethodSkeleton from '../components/PaymentMethodSkeleton';
import { showPaymentMethodAddedToast, claimPaymentMethodToast } from '../paymentMethodToast';

const GATEWAYS = [
  {
    gateway: 'paystack',
    label: 'Paystack',
    badgeClass: 'bg-sky-50 text-sky-700 ring-sky-200',
  },
  {
    gateway: 'flutterwave',
    label: 'Flutterwave',
    badgeClass: 'bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-200',
  },
];

export default function PaymentMethodsPage() {
  // PRD 216/243: state lives in the payment-methods store.
  // ACCEPTED-DEVIATION (no Stripe Elements / manual card form):
  // Paystack reusable authorizations and Flutterwave card tokens are
  // only issued from a verified charge transaction — there is no
  // standalone gateway tokenize/authorization endpoint in this system,
  // and a client-created payment_methods row is deliberately never
  // chargeable (reusable=false). Adding a card standalone would require
  // a real authorization charge (amount + refund/void policy) that has
  // not been product-approved, so cards are captured only with consent
  // at checkout (PaymentMethodCaptureService). The Add New Card modal
  // explains this and routes to browsing/checkout; raw PAN is never
  // collected or sent to our backend.
  const [addCardOpen, setAddCardOpen] = useState(false);
  const methods = usePaymentMethodsStore((state) => state.methods);
  const loading = usePaymentMethodsStore((state) => state.isLoading);
  const error = usePaymentMethodsStore((state) => state.error);
  const busyId = usePaymentMethodsStore((state) => state.busyId);
  const fetchList = usePaymentMethodsStore((state) => state.fetchList);
  const removeMethod = usePaymentMethodsStore((state) => state.removeMethod);
  const setDefaultMethod = usePaymentMethodsStore((state) => state.setDefaultMethod);

  const fetchMethods = () => fetchList().catch(() => undefined);
  // PRD 270: ?highlight=<id> (e.g. from a just-saved-method link)
  // scrolls to and rings that card once the list loads.
  const [searchParams] = useSearchParams();
  const highlightId = searchParams.get('highlight');
  const highlightRef = useRef(null);
  const navigate = useNavigate();
  const toastedHighlightRef = useRef(null);
  useEffect(() => {
    if (highlightId && methods.some((m) => String(m.id) === highlightId)) {
      highlightRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      // PRD 270 settings producer: landing here with a just-added
      // method id confirms the addition with the same toast/action.
      if (toastedHighlightRef.current !== highlightId) {
        toastedHighlightRef.current = highlightId;
        // Skip when the checkout toast already fired for this method.
        if (claimPaymentMethodToast(null, highlightId)) {
          showPaymentMethodAddedToast(navigate, highlightId);
        }
      }
    }
  }, [highlightId, methods, navigate]);

  useEffect(() => {
    if (!addCardOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setAddCardOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [addCardOpen]);

  useEffect(() => {
    fetchMethods();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSetDefault = async (id) => {
    try {
      await setDefaultMethod(id);
      showToast('Default updated', 'This payment method is now your default.', 'success');
    } catch {
      // PRD 324: UI stays unchanged; offer Retry in the toast.
      if (showToastWithAction) {
        showToastWithAction(
          'Could not set as default. Please try again.', '', 'error', 'Retry',
          () => { void handleSetDefault(id); },
        );
      } else {
        showToast('Could not set as default. Please try again.', '', 'error');
      }
    }
  };

  const handleRemove = async (id) => {
    // Confirmation happens inline in PaymentMethodCard. A failed
    // delete leaves the method in the list (store does not mutate
    // before the API confirms).
    try {
      await removeMethod(id);
      showToast('Payment method removed', 'It has been removed from your account.', 'success');
    } catch {
      if (showToastWithAction) {
        showToastWithAction(
          'Could not remove this payment method. Please try again.', '', 'error', 'Retry',
          () => { void handleRemove(id); },
        );
      } else {
        showToast('Could not remove this payment method. Please try again.', '', 'error');
      }
    }
  };

  return (
    <div>
      <PaymentPageHeader
        title="Payment Methods"
        subtitle="Manage the cards and payment options you use to pay for Eventiq orders."
        crumbs={[
          { label: 'Settings', to: '/settings' },
          { label: 'Payment Methods' },
        ]}
      />

      <div className="rounded-xl border border-slate-200 bg-white p-5 mb-6">
        <h3 className="text-sm font-semibold text-slate-900">Supported gateways</h3>
        <p className="mt-1 text-xs text-slate-500">
          Eventiq accepts payments through Paystack and Flutterwave. A method is only saved when you
          tick “Save this method for next time” at checkout. Methods marked “Ready to pay” can be charged
          in one click; “Display only” methods cannot be charged and must be re-saved at checkout.
        </p>
        <button
          type="button"
          onClick={() => setAddCardOpen(true)}
          className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
        >
          Add New Card
        </button>
        <div className="mt-3 flex flex-wrap gap-2">
          {GATEWAYS.map((g) => (
            <span
              key={g.gateway}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${g.badgeClass}`}
            >
              {g.label}
            </span>
          ))}
        </div>
      </div>

      {loading ? (
        <PaymentMethodSkeleton />
      ) : error ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-5" role="alert">
          <p className="text-sm font-medium text-rose-900">{error}</p>
          <button
            type="button"
            onClick={fetchMethods}
            className="mt-3 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 transition-colors"
          >
            Retry
          </button>
        </div>
      ) : methods.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          No saved payment methods yet. Tick “Save this method for next time” at checkout and it will appear here.
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Saved payment methods">
          {methods.map((method) => (
            <li key={method.id} id={`payment-method-${method.id}`}
              ref={String(method.id) === highlightId ? highlightRef : undefined}
              className={String(method.id) === highlightId ? 'rounded-xl ring-2 ring-indigo-500' : undefined}>
              <PaymentMethodCard
                method={method}
                busy={busyId !== null}
                onSetDefault={handleSetDefault}
                onRemove={handleRemove}
              />
            </li>
          ))}
        </ul>
      )}
      {addCardOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/40 p-4"
          role="dialog" aria-modal="true" aria-labelledby="add-card-title"
          onClick={() => setAddCardOpen(false)}>
          <div className="max-h-full w-full max-w-md overflow-y-auto rounded-xl bg-white p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}>
            <h3 id="add-card-title" className="text-lg font-bold text-slate-900">Add a new card</h3>
            <p className="mt-2 text-sm text-slate-600">
              For your security, Eventiq never collects card numbers directly.
              Paystack and Flutterwave only issue a reusable saved-card token
              after a verified payment, so a new card is saved when you pay:
              tick “Save this method for next time” at checkout and the card will
              appear here, ready for one-click payment.
            </p>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setAddCardOpen(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium">
                Cancel
              </button>
              <Link to="/events" onClick={() => setAddCardOpen(false)}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">
                Browse events to check out
              </Link>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}