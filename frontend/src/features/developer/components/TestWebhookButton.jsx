import React, { useState } from 'react';
import { showToast } from '../../../lib/api';
import { useWebhooksStore } from '../store/developerStores';

/** Sends a real test delivery via POST /developer/webhooks/{id}/test and
 * reports the endpoint's actual response. */
export default function TestWebhookButton({ webhookId, onResult }) {
  const [sending, setSending] = useState(false);
  const sendTestPayload = useWebhooksStore((state) => state.sendTestPayload);
  const send = async () => {
    setSending(true);
    try {
      const data = await sendTestPayload(webhookId);
      onResult?.(data);
      if (data.success) showToast('Test sent successfully', `Endpoint responded ${data.status_code ?? ''}.`.trim(), 'success');
      else showToast('Test delivery failed', data.error || `Endpoint responded ${data.status_code ?? 'with an error'}.`, 'error');
    } catch (err) {
      showToast('Test delivery failed', err?.response?.data?.message || 'Could not send the test webhook.', 'error');
    } finally { setSending(false); }
  };
  return (
    <button type="button" onClick={send} disabled={sending} aria-busy={sending}
      className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
      {sending ? 'Sending…' : 'Send test'}
    </button>
  );
}
